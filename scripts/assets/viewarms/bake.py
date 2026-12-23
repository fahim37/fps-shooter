"""
Paints the glove and sleeve and works out which bones carry them. Every texel is evaluated on the
fine solid itself, so the low mesh is lit as if it had all of the sculpt's detail.
Usage: python bake.py <work dir> [glove texture size]   (1024; 512 is quicker, for trying things out)
Writes <work>/viewarms.json (one right arm, hand frame, metres) and base.png, normal.png, orm.png:
the glove on the left half of the picture, the sleeve on the right.
"""
import json, os, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image
from scipy import ndimage
import sleeve
from hand import CHAINS, FINGERS, RADII, Joints, base, frame, glove, gradient, guard, knuckle_line, length, along, round_cone, strap
from noise import fbm, noise
from paint import lead, palm_side

work = sys.argv[1]
SIZE = int(sys.argv[2]) if len(sys.argv) > 2 else 1024
WORKERS = max(1, (os.cpu_count() or 4) // 3)
t0 = time.time()
j = Joints(f"{work}/joints.json")


def step(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def near(x, width):
    return np.exp(-(x / width) ** 2)


# ---------------------------------------------------------------- skin weights
BONES = ["hand"] + [f"{f}_0{k}" for f in CHAINS for k in (1, 2, 3)] + ["lowerarm", "upperarm"]


def glove_weights(p, tris):
    w = np.zeros((len(p), len(BONES)))
    _, t, d = lead(p, j)
    share = np.exp(-(d - d.min(-1, keepdims=True)) / 2.4)
    share /= share.sum(-1, keepdims=True)
    w[:, 0] = share[:, 5]
    for i, f in enumerate(CHAINS):
        c = j.chain[f]
        l1 = np.linalg.norm(c[1] - c[0]); l2 = l1 + np.linalg.norm(c[2] - c[1])
        s1 = step(-4, 26, t[:, i]) if f == "thumb" else step(-9, 9, t[:, i])
        s2, s3 = step(l1 - 7, l1 + 7, t[:, i]), step(l2 - 6, l2 + 6, t[:, i])
        k = 1 + 3 * i
        for col, part in ((0, 1 - s1), (k, s1 * (1 - s2)), (k + 1, s1 * s2 * (1 - s3)), (k + 2, s1 * s2 * s3)):
            w[:, col] += share[:, i] * part
    # The heel of the thumb and the web follow the thumb part of the way.
    a, b = j.chain["thumb"][0], j.chain["thumb"][1]
    pull = 0.75 * step(22, 3, round_cone(p, a, b, 13, 11)) * step(-6, 26, (p - a) @ (b - a) / np.linalg.norm(b - a))
    k = 1 + 3 * CHAINS.index("thumb")
    moved = w[:, 0] * pull
    w[:, 0] -= moved; w[:, k] += moved
    low = step(10, -24, p[:, 1])[:, None]
    w *= 1 - low; w[:, BONES.index("lowerarm")] += low[:, 0]
    # Even them out over the surface, so no crease forms where two rules meet.
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]); edges = np.concatenate([edges, edges[:, ::-1]])
    count = np.bincount(edges[:, 0], minlength=len(p))[:, None]
    for _ in range(3):
        around = np.zeros_like(w); np.add.at(around, edges[:, 0], w[edges[:, 1]])
        w = 0.5 * w + 0.5 * around / count
    return w


def top4(w):
    order = np.argsort(-w, 1)[:, :4]
    best = np.take_along_axis(w, order, 1)
    best[best < 0.01] = 0
    return order, best / best.sum(1, keepdims=True)


# ---------------------------------------------------------------- rasterising
def raster(tris, uv, attrs, size):
    """Interpolates per-corner `attrs` (n, 3, k) over a size x size picture; returns values, triangle ids."""
    out = np.zeros((size, size, attrs.shape[-1])); ids = np.full((size, size), -1)
    px = np.stack([uv[..., 0] * size, (1 - uv[..., 1]) * size], -1) - 0.5
    for n in range(len(tris)):
        a, b, c = px[n]
        x0, y0 = np.maximum(np.floor(px[n].min(0)).astype(int) - 1, 0); x1, y1 = np.minimum(np.ceil(px[n].max(0)).astype(int) + 1, size - 1)
        area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(area) < 1e-9 or x1 < x0 or y1 < y0: continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
        wb = ((gx - a[0]) * (c[1] - a[1]) - (gy - a[1]) * (c[0] - a[0])) / area
        wc = ((b[0] - a[0]) * (gy - a[1]) - (b[1] - a[1]) * (gx - a[0])) / area
        wa = 1 - wb - wc
        # A hair over the edge, so neighbouring triangles leave no gaps.
        m = (wa > -0.02) & (wb > -0.02) & (wc > -0.02)
        m &= (ids[y0:y1 + 1, x0:x1 + 1] < 0) | ((wa >= 0) & (wb >= 0) & (wc >= 0))
        yy, xx = gy[m], gx[m]
        out[yy, xx] = wa[m][:, None] * attrs[n, 0] + wb[m][:, None] * attrs[n, 1] + wc[m][:, None] * attrs[n, 2]
        ids[yy, xx] = n
    return out, ids


def slopes(tris_p, uv):
    """Per triangle: how the surface point moves with u and v as directions (gradients of u and -v on it), mm-true."""
    e1, e2 = tris_p[:, 1] - tris_p[:, 0], tris_p[:, 2] - tris_p[:, 0]
    d1, d2 = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
    det = d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]
    det = np.where(np.abs(det) < 1e-12, 1e-12, det)[:, None]
    du = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / det
    dv = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) / det
    return du, dv


def tangent_normals(n_want, n_low, du, dv, height, covered, size):
    """Tangent-space normals (glTF: +Y toward -v in the picture) for a wanted normal plus a height field (mm)."""
    filled = spread(height[..., None], covered)[..., 0]
    hx = (np.roll(filled, -1, 1) - np.roll(filled, 1, 1)) / 2 * size  # per unit u
    hy = (np.roll(filled, 1, 0) - np.roll(filled, -1, 0)) / 2 * size  # per unit v (v up the picture)
    unit = lambda v: v / np.maximum(length(v), 1e-9)[..., None]
    n = unit(n_low)
    tu, tv = unit(du - n * np.sum(du * n, -1, keepdims=True)), unit(dv - n * np.sum(dv * n, -1, keepdims=True))
    # Slope of the height along each tangent: change per u over the length of du.
    bump = hx[..., None] / np.maximum(length(du), 1e-6)[..., None] * tu + hy[..., None] / np.maximum(length(dv), 1e-6)[..., None] * tv
    want = unit(unit(n_want) - bump)
    return np.stack([np.sum(want * tu, -1), np.sum(want * tv, -1), np.maximum(np.sum(want * n, -1), 0.05)], -1)


def spread(img, covered):
    """Carries the edge texels of every island outward, so mip levels do not bleed in from the gaps."""
    _, (iy, ix) = ndimage.distance_transform_edt(~covered, return_indices=True)
    return img[iy, ix]


def srgb(*c):
    return np.array(c, float) / 255


def mix(a, b, k):
    return a + (b - a) * np.asarray(k)[..., None]


# ---------------------------------------------------------------- the glove's materials
FABRIC, FABRIC_DARK = srgb(112, 113, 92), srgb(80, 82, 66)
SUEDE, SUEDE_WORN = srgb(66, 58, 48), srgb(104, 92, 74)
RUBBER, WEB, THREAD = srgb(43, 45, 46), srgb(52, 53, 47), srgb(150, 146, 120)


def paint_glove(p, n):
    part, t, _ = lead(p, j)
    s = palm_side(p, j)
    b = base(p, j)
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    on_guard, on_strap = step(0.5, 1.2, b) * (guard(p, j, b) < 0.45), step(0.4, 1.0, b) * (strap(p, b) < 0.45)
    on_guard = np.where(on_strap > 0.5, 0, on_guard)
    sewn = np.maximum(on_guard, on_strap)
    inner = step(0.35, -0.35, s) * (1 - sewn)
    height = np.zeros(p.shape[:-1])
    grain = fbm(p / 1.1, 3, 2)
    big = fbm(p / 17, 9, 3)

    # The knit back and the suede palm.
    knit = np.sin(2 * np.pi * (y + z * 0.5) / 1.9) * np.sin(2 * np.pi * (z - y * 0.12) / 1.7)
    color = mix(FABRIC, FABRIC_DARK, 0.32 + 0.22 * knit + 0.25 * big)
    height += (1 - inner) * (1 - sewn) * (0.075 * knit + 0.35 * big)
    suede = mix(SUEDE, SUEDE_WORN, np.clip(0.18 + 0.35 * big + 0.18 * grain, 0, 1))
    color = mix(color, suede, inner)
    height += inner * (0.09 * grain + 0.3 * big)
    rough = 0.86 + 0.08 * inner + 0.04 * grain

    # The seam between them: the edges pulled down into it, a row of stitches on the fabric side.
    seam_on = (1 - sewn) * step(-26, -20, y)
    lie = np.where(part < 5, np.take_along_axis(t, np.minimum(part, 4)[..., None], -1)[..., 0], y)
    height += seam_on * (0.5 * near(np.abs(s) - 1.7, 1.2) - 0.75 * near(s, 0.55))
    stitch = seam_on * near(s - 2.6, 0.42) * step(-0.15, 0.25, np.cos(2 * np.pi * lie / 3.4))
    height += 0.28 * stitch
    color = mix(color, THREAD, stitch * 0.75)
    color = color * (1 - 0.45 * seam_on * near(s, 0.8))[..., None]

    # Per finger: a ribbed pad on the back of each segment, grooves where the joints bend.
    for i, f in enumerate(CHAINS):
        c = j.chain[f]; r = RADII[f]
        l1 = np.linalg.norm(c[1] - c[0]); l2 = l1 + np.linalg.norm(c[2] - c[1]); l3 = l2 + np.linalg.norm(c[3] - c[2])
        _, at, _ = along(p, c)
        side = np.cross(c[2] - c[1], j.back[f]); side /= np.linalg.norm(side)
        across = (p - at) @ side
        mine = (part == i) * (1 - sewn)
        ti = t[..., i]
        back = step(1.0, 3.5, s) * mine
        for lo, hi, rr in ((l1 * (0.34 if f != "thumb" else 0.62), l1 - 7.5, r[1]), (l1 + 7.5, l2 - 6.5, r[2])):
            if hi - lo < 7: continue
            box = np.maximum(np.abs(across) - rr * 0.60, np.abs(ti - (lo + hi) / 2) - (hi - lo) / 2)
            pad = step(0.5, -0.5, box) * back
            ribs = 0.5 + 0.5 * np.cos(2 * np.pi * (ti - lo) / 3.6)
            height += pad * (0.95 + 0.4 * ribs) - 0.25 * near(box - 0.7, 0.6) * back
            color = mix(color, mix(RUBBER, FABRIC_DARK, 0.42), pad * 0.92)
            rough = rough - 0.22 * pad
        for joint in (l1, l2):
            for off in (-3.4, 0, 3.4):
                g = near(ti - joint - off, 0.75) * back
                height -= 0.55 * g; color = color * (1 - 0.25 * g)[..., None]
            g = near(ti - joint - 0.6 * np.sin(across / 3), 0.9) * inner * mine
            height -= 0.6 * g; color = color * (1 - 0.3 * g)[..., None]
        # A cap of suede over the fingertip, sewn on across the back.
        edge = ti - (l2 + (l3 - l2) * 0.42)
        cap = step(-0.4, 0.4, edge) * mine
        color = mix(color, suede * 0.92, cap * (1 - inner)); height += cap * (1 - inner) * (0.35 + 0.08 * grain)
        line = near(edge, 0.6) * mine * (1 - inner)
        height -= 0.55 * line
        st = near(edge - 2.0, 0.42) * step(-0.15, 0.25, np.cos(2 * np.pi * across / 3.2)) * mine * (1 - inner)
        height += 0.25 * st; color = mix(color, THREAD, st * 0.6)

    # Creases of the palm, and a second layer of suede where it wears.
    in_palm = inner * (part == 5)
    for y0, bow, k in ((80, 0.10, 1.0), (62, 0.30, 0.8)):
        line = near(y - (y0 + bow * z + 3 * np.sin(z / 17)), 1.3) * step(36, 24, np.abs(z + 4)) * in_palm
        height -= 0.8 * k * line; color = color * (1 - 0.22 * line)[..., None]
    patch = np.maximum(np.abs(y - 93) - 11, np.abs(z + 5) - 41)
    heel = length(np.stack([(y - 34) / 1.0, (z + 32) / 0.62], -1)) - 25
    for d in (patch, heel):
        on = step(0.4, -0.4, d) * in_palm
        height += 0.55 * on; color = color * (1 - 0.13 * on)[..., None]
        st = near(d + 2.2, 0.42) * step(-0.15, 0.25, np.cos(2 * np.pi * (y + z) / 3.2)) * in_palm
        height += 0.22 * st; color = mix(color, THREAD, st * 0.5)

    # The moulded guard: matt rubber, lined across each knuckle, worn at its high points.
    y0 = knuckle_line(j, z)
    lines = near(((y - y0) + 4) % 5.2 - 2.6, 0.55) * step(2.2, 3.2, b)
    height -= on_guard * 0.45 * lines
    worn = step(3.6, 5.2, b)
    color = mix(color, mix(RUBBER, srgb(92, 94, 92), 0.55 * worn + 0.12 * grain), on_guard)
    rough = np.where(on_guard > 0.5, 0.52 + 0.1 * grain - 0.1 * worn, rough)

    # Webbing round the wrist, its hook-and-loop tab, and the hem.
    weave = np.sin(2 * np.pi * z / 1.5 + np.pi * np.floor(y / 1.1)) * 0.5
    height += on_strap * 0.10 * weave
    is_tab = on_strap * step(2.3, 2.8, b)
    strap_color = mix(WEB, WEB * 1.5, 0.3 + 0.3 * weave)
    color = mix(color, strap_color, on_strap)
    edge = np.minimum(np.abs(np.abs(y + 17) - 5.6), np.abs(np.abs(z + 2) - 14.6))
    st = is_tab * near(edge, 0.45) * step(-0.15, 0.25, np.cos(2 * np.pi * (y + z) / 3.0))
    height += 0.25 * st; color = mix(color, THREAD, st * 0.7)
    rough = np.where(on_strap > 0.5, 0.8, rough)
    return np.clip(color, 0, 1), np.clip(rough, 0.2, 1), height


def solid(q):
    return glove(q, j)


def occlusion(p, n, field, steps=((1.5, 0.30), (4, 0.28), (9, 0.24), (18, 0.18))):
    dark = 0
    for h, k in steps:
        dark = dark + k * np.clip((h - field(p + n * h)) / h, 0, 1)
    return 1 - np.clip(dark, 0, 0.85)


def glove_texels(p, n_low):
    """Everything the glove's texels need, for points near its surface."""
    for _ in range(2): p = p - n_low * np.clip(solid(p), -1.2, 1.2)[:, None]
    n_want = gradient(solid, p, 0.25)
    return (n_want, *paint_glove(p, n_want), occlusion(p, n_want, solid))


def picture(values, mask, size):
    out = np.zeros((size, size) + values.shape[1:]); out[mask] = values
    return out


def finish(mask, p_tris, uv, ids, n_want, n_low, color, rough, ao, height, alpha, size):
    du, dv = slopes(p_tris, uv)
    h = picture(height, mask, size)
    N = tangent_normals(picture(n_want, mask, size), picture(n_low, mask, size), du[np.maximum(ids, 0)], dv[np.maximum(ids, 0)], h, mask, size)
    # Shade gathers in what lies below its surroundings.
    filled = spread(h[..., None], mask)[..., 0]
    hollow = np.clip((ndimage.gaussian_filter(filled, 3) - filled) * 0.55, -0.12, 0.35)
    a = np.clip(picture(ao, mask, size) - hollow, 0.1, 1)
    col = picture(color, mask, size) * (0.72 + 0.28 * a)[..., None]
    base = spread(np.concatenate([col, np.full((size, size, 1), alpha)], -1), mask)
    orm = spread(np.stack([a, picture(rough, mask, size), np.zeros((size, size))], -1), mask)
    return base, spread(N, mask), orm


def sleeve_normal(turn, y, detail=True, h=0.35):
    a = sleeve.surface(turn + h / 45, y, 0, detail) - sleeve.surface(turn - h / 45, y, 0, detail)
    b = sleeve.surface(turn, y + h, 0, detail) - sleeve.surface(turn, y - h, 0, detail)
    n = np.cross(b, a)
    n /= length(n)[..., None]
    out = np.stack([np.cos(turn), np.zeros_like(turn), np.sin(turn)], -1)
    return n * np.sign(np.sum(n * out, -1, keepdims=True))


def sleeve_texels(turn, y):
    """The same for the sleeve, at `turn` round it and `y` along it."""
    want = sleeve_normal(turn, y)
    fold = sleeve.folds(turn, y); tab = sleeve.tab(turn, y)
    around = turn * 45
    # Dark, as the soldier's jacket is: the team colour is laid over how bright it is.
    CLOTH, CLOTH_WORN = srgb(70, 71, 58), srgb(98, 98, 81)
    q = np.stack([np.cos(turn) * 45, y, np.sin(turn) * 45], -1)
    rough_noise, blotch = fbm(q / 1.3, 41, 2), fbm(q / 26, 43, 3)
    twill = np.sin(2 * np.pi * (around * 0.8 + y) / 1.9)
    ripstop = np.maximum(near((around + 3) % 6.0 - 3, 0.35), near((y + 3) % 6.0 - 3, 0.35))
    s_height = 0.07 * twill + 0.09 * ripstop + 0.05 * rough_noise
    s_color = mix(CLOTH, CLOTH_WORN, np.clip(0.22 + 0.085 * fold + 0.10 * twill + 0.35 * blotch + 0.12 * ripstop, 0, 1))
    # Seams: along the underside, round the hem and the tab, each with its stitching.
    s_rough = 0.9 + 0.05 * rough_noise
    under = np.angle(np.exp(1j * (turn - 1.12 * np.pi))) * 45
    for d, run, off, on in ((under, y, 2.4, y < sleeve.CUFF_HEM), (y - sleeve.CUFF_HEM, around, 2.6, True), (y + 40.5, around, None, True)):
        if off is None: line = near(d, 0.42)
        else:
            s_height += on * (0.45 * near(d - 1.4, 1.1) - 0.65 * near(d, 0.5)); s_color *= (1 - 0.35 * on * near(d, 0.8))[:, None]
            line = near(np.abs(d) - off, 0.40)
        dash = line * step(-0.15, 0.25, np.cos(2 * np.pi * run / 3.4)) * on
        s_height += 0.24 * dash; s_color = mix(s_color, srgb(136, 134, 114), dash * 0.55)
    tab_edge = np.maximum(np.abs(np.angle(np.exp(1j * (turn - 0.15))) * 34) - 21, np.abs(y + 51) - 9.5)
    dash = near(tab_edge + 2.4, 0.42) * step(-0.15, 0.25, np.cos(2 * np.pi * (around + y) / 3.4))
    s_height += 0.24 * dash; s_color = mix(s_color, srgb(136, 134, 114), dash * 0.6)
    s_color *= (1 - 0.4 * near(tab_edge - 0.8, 0.8))[:, None]
    low_n = sleeve_normal(turn, y, True, 5.0)
    # Straight round and along: the tangents are known, no triangles needed.
    du = (sleeve.surface(turn + 0.01, y) - sleeve.surface(turn - 0.01, y)) / 0.02 * 2 * np.pi
    per_v = np.where(y > sleeve.ARM_END, (sleeve.CUFF - sleeve.ARM_END) / (1 - sleeve.ARM_SHARE), (sleeve.ARM_END - sleeve.END) / sleeve.ARM_SHARE) / 0.976
    dv = (sleeve.surface(turn, y + 0.5) - sleeve.surface(turn, y - 0.5)) * per_v[:, None]
    return want, low_n, du, dv, s_height, s_color, s_rough, fold + 2.0 * tab


def main():
    low = np.load(f"{work}/glove_low.npz")
    v, tris, tri_uv = low["verts"], low["tris"], low["tri_uv"]
    if np.mean(np.einsum("ij,ij->i", np.cross(v[tris[:, 1]] - v[tris[:, 0]], v[tris[:, 2]] - v[tris[:, 0]]), gradient(solid, v[tris].mean(1)))) < 0:
        tris, tri_uv = tris[:, ::-1], tri_uv[:, ::-1]
    vn = gradient(solid, v, 1.6)
    weights = glove_weights(v, tris)
    img, ids = raster(tris, tri_uv, np.concatenate([v[tris], vn[tris]], -1), SIZE)
    cover = ids >= 0
    p, n_low = img[cover][:, :3], img[cover][:, 3:]
    n_low /= length(n_low)[:, None]
    sv, st, sp = sleeve.grid()
    s_uv = np.stack([sp[:, 0], 0.012 + 0.976 * sleeve.to_v(np.minimum(sp[:, 1], sleeve.CUFF))], -1)
    # The turned-in edge takes the cuff's own colour, from just below its rim.
    tucked = np.arange(len(sv)) < 3 * (sleeve.ROUND + 1)
    s_uv[tucked, 1] = 0.988 - np.repeat([0.03, 0.02, 0.008], sleeve.ROUND + 1)
    gx, gy = np.meshgrid((np.arange(SIZE) + 0.5) / SIZE, 1 - (np.arange(SIZE) + 0.5) / SIZE)
    turn = gx.ravel() * 2 * np.pi
    y = sleeve.to_y((gy.ravel() - 0.012) / 0.976)
    sn = sleeve_normal(sp[:, 0] * 2 * np.pi, np.minimum(sp[:, 1], sleeve.CUFF), True, 2.5)
    # The turned-in edge faces the glove, its rim the hand.
    ring = sleeve.ROUND + 1
    sn[:2 * ring] *= -1; sn[2 * ring:3 * ring] = (0, 1, 0)
    # Texels do not depend on each other: a few processes take a slice each.
    with ProcessPoolExecutor(WORKERS) as pool:
        n = WORKERS * 3
        g = [pool.submit(glove_texels, *part) for part in zip(np.array_split(p, n), np.array_split(n_low, n))]
        c = [pool.submit(sleeve_texels, *part) for part in zip(np.array_split(turn, n), np.array_split(y, n))]
        n_want, color, rough, height, ao = (np.concatenate(x) for x in zip(*(f.result() for f in g)))
        want, low_n, du, dv, s_height, s_color, s_rough, fold_map = (np.concatenate(x) for x in zip(*(f.result() for f in c)))
    print(f"painted {time.time() - t0:.1f} s")
    glove_maps = finish(cover, v[tris], tri_uv, ids, n_want, n_low, color, rough, ao, height, 128 / 255, SIZE)
    square = lambda a: a.reshape((SIZE, SIZE) + a.shape[1:])
    deep = ndimage.gaussian_filter(square(fold_map), SIZE / 60, mode=("nearest", "wrap")) - square(fold_map)
    s_a = np.clip(1 - np.clip(deep, 0, 9) * 0.16, 0.3, 1)
    N = tangent_normals(square(want), square(low_n), square(du), square(dv), square(s_height), np.ones((SIZE, SIZE), bool), SIZE)
    s_col = np.clip(square(s_color), 0, 1) * (0.62 + 0.38 * s_a)[..., None]
    sleeve_maps = (np.concatenate([s_col, np.ones((SIZE, SIZE, 1))], -1), N, np.stack([s_a, np.clip(square(s_rough), 0, 1), np.zeros((SIZE, SIZE))], -1))

    save = lambda a, name, mode: Image.fromarray(np.uint8(np.clip(a, 0, 1) * 255 + 0.5), mode).save(f"{work}/{name}")
    joined = [np.concatenate([a, b], 1) for a, b in zip(glove_maps, sleeve_maps)]
    save(joined[0], "base.png", "RGBA"); save(joined[1] * 0.5 + 0.5, "normal.png", "RGB"); save(joined[2], "orm.png", "RGB")

    # One vertex per position and texture point.
    key = np.round(np.concatenate([tris.reshape(-1, 1), tri_uv.reshape(-1, 2) * 1e5], -1)).astype(np.int64)
    uniq, index = np.unique(key, axis=0, return_inverse=True)
    at = uniq[:, 0]; g_uv = uniq[:, 1:] / 1e5
    sw = np.zeros((len(sv), len(BONES)))
    bend = step(-208, -272, np.minimum(sp[:, 1], sleeve.CUFF)); sw[:, BONES.index("lowerarm")] = 1 - bend; sw[:, BONES.index("upperarm")] = bend
    joints, wts = top4(np.concatenate([weights[at], sw]))
    positions = np.concatenate([v[at], sv]) / 1000
    uvs = np.concatenate([np.stack([g_uv[:, 0] * 0.5, 1 - g_uv[:, 1]], -1), np.stack([0.5 + s_uv[:, 0] * 0.5, 1 - s_uv[:, 1]], -1)])
    faces = np.concatenate([index.reshape(-1, 3), st + len(at)])
    normals = np.concatenate([vn[at], sn])
    # Both pieces wind the same way all over; turn a piece over if that is inward.
    fn = np.cross(positions[faces[:, 1]] - positions[faces[:, 0]], positions[faces[:, 2]] - positions[faces[:, 0]])
    outward = np.sum(fn * normals[faces].sum(1), -1)
    for piece in (np.arange(len(faces)) < len(index) // 3, np.arange(len(faces)) >= len(index) // 3):
        if outward[piece].sum() < 0: faces[piece] = faces[piece][:, ::-1]
    json.dump({
        "bones": BONES, "position": np.round(positions, 6).ravel().tolist(), "normal": np.round(normals, 4).ravel().tolist(),
        "uv": np.round(uvs, 5).ravel().tolist(), "joints": joints.ravel().tolist(), "weights": np.round(wts, 4).ravel().tolist(), "index": faces.ravel().tolist(),
    }, open(f"{work}/viewarms.json", "w"))
    print(f"{len(positions)} vertices, {len(faces)} triangles per arm in {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
