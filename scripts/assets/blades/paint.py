"""
The textures, worked out texel by texel from the same formulas as the mesh: colour, metal and
roughness, and a normal map holding whatever the coarse mesh leaves out (the silk's weave, the
groove, the engraving, the scratches of the polish). Then everything goes to <work> for
scripts/assets/blades.ts: <atlas>_base/normal/orm.png and blades.json.
Usage: python paint.py <work>   (after build.py and shade.py)
"""
import json
import os
import sys
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "viewarms"))
import build as B  # noqa: E402
import shapes as S  # noqa: E402
from noise import fbm, noise  # noqa: E402
from shapes import mix, smooth  # noqa: E402

# Bare steel is a mirror: with dark surroundings it would vanish. A little of it is left to the light itself.
STEEL = 0.9
FINE = 2  # texels are worked out this many times finer each way, then averaged


def rgb(*c):
    return np.array(c, float)


def tint(k, a, b):
    """Blend of two colours by a field."""
    return a + (b - a) * np.clip(k, 0, 1)[..., None]


def n3(a, b, seed=0, octaves=3, c=0.0):
    return fbm(np.stack([a, b, np.full(np.shape(a), c + 0.37)], -1), seed, octaves)


def line(d, half, soft):
    """1 on a line of this half width, fading over `soft`."""
    return smooth(half + soft, half, np.abs(d))


# ------------------------------------------------------------------ gathering the texels

def raster(parts, size):
    """What each texel shows: the triangle's paint, its formula numbers, normal and texel directions."""
    w, h = size[0] * FINE, size[1] * FINE
    paint = np.full((h, w), -1, np.int16)
    field = np.zeros((h, w, 16), np.float32)
    names = []
    for part in parts:
        for p, n, uv, q, name, hidden in zip(*(part[k] for k in ("p", "n", "uv", "q", "paint", "mirrored"))):
            if hidden:
                continue
            if name not in names:
                names.append(name)
            t = uv * FINE
            e1, e2 = t[1] - t[0], t[2] - t[0]
            det = e1[0] * e2[1] - e1[1] * e2[0]
            if abs(det) < 1e-6:
                continue
            x0, y0 = np.maximum(np.floor(t.min(0) - 1.5).astype(int), 0)
            x1, y1 = np.minimum(np.ceil(t.max(0) + 1.5).astype(int), [w - 1, h - 1])
            if x1 < x0 or y1 < y0:
                continue
            X, Y = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
            dx, dy = X + 0.5 - t[0, 0], Y + 0.5 - t[0, 1]
            b = (dx * e2[1] - dy * e2[0]) / det
            c = (dy * e1[0] - dx * e1[1]) / det
            a = 1 - b - c
            # A hair over the edge, so neighbouring triangles leave no gap.
            slack = 0.75 * np.array([np.hypot(*(t[2] - t[1])), np.hypot(*e2), np.hypot(*e1)]) / abs(det)
            inside = (a > -slack[0]) & (b > -slack[1]) & (c > -slack[2])
            sure = (a >= 0) & (b >= 0) & (c >= 0)
            window = paint[y0:y1 + 1, x0:x1 + 1]
            take = inside & (sure | (window < 0))
            if not take.any():
                continue
            k = np.stack([a[take], b[take], c[take]], -1)
            # How space moves per texel across and down.
            pu = ((p[1] - p[0]) * e2[1] - (p[2] - p[0]) * e1[1]) / det
            pv = ((p[2] - p[0]) * e1[0] - (p[1] - p[0]) * e2[0]) / det
            window[take] = names.index(name)
            f = field[y0:y1 + 1, x0:x1 + 1]
            f[take] = np.concatenate([k @ q, k @ n, k @ p, np.broadcast_to(np.concatenate([pu, pv]), (len(k), 6)), np.ones((len(k), 1))], -1)
    return paint, field, names


# ------------------------------------------------------------------ shared patterns

def scallops(x, y, r):
    """Seigaiha, the overlapping wave crests: height 0..1 and how near the outline of a crest."""
    best = np.zeros(np.shape(x))
    row0 = np.floor(y / (r / 2)).astype(int)
    done = np.zeros(np.shape(x), bool)
    d = np.zeros(np.shape(x))
    # Front rows cover the ones behind.
    for j in range(-1, 4):
        row = row0 - 1 + j
        cy = row * r / 2 - r * 0.25
        cx = np.round((x - (row % 2) * r) / (2 * r)) * 2 * r + (row % 2) * r
        dist = np.hypot(x - cx, y - cy) / r
        hit = (dist <= 1) & ~done
        d = np.where(hit, dist, d)
        done |= hit
    rings = np.max([smooth(0.085, 0.03, np.abs(d - at)) for at in (0.3, 0.6, 0.92)], 0)
    return np.where(done, rings, best)


GOLD, GOLD_DEEP = rgb(0.93, 0.76, 0.43), rgb(0.70, 0.48, 0.20)
PATINA = rgb(0.17, 0.14, 0.13)
SILK, SILK_LIGHT, SILK_DARK = rgb(0.055, 0.105, 0.285), rgb(0.125, 0.22, 0.47), rgb(0.018, 0.032, 0.095)


def gold(x, y, seed=1, rough=0.27):
    """Soft, hand-finished gold: slightly uneven colour and shine."""
    cloud = n3(x / 6, y / 6, seed)
    c = tint(0.45 + 0.4 * cloud, GOLD, mix(GOLD, GOLD_DEEP, 0.35))
    scratch = n3(x / 0.35, y / 7, seed + 5, 2)
    return dict(color=c, metal=np.ones_like(x), rough=np.clip(rough + 0.06 * cloud + 0.05 * scratch, 0.12, 1), height=0.006 * scratch)


def inlay(x, y, relief, seed, base=None):
    """Raised gold over a dark patinated ground. `relief` 0..1."""
    g = gold(x, y, seed)
    ground = PATINA * (1 + 0.35 * n3(x / 2, y / 2, seed + 3))[..., None]
    k = smooth(0.25, 0.6, relief)
    # Gold rubbed bright on its high points, dark where the tools could not reach.
    c = tint(k, ground, g["color"] * (0.72 + 0.28 * smooth(0.4, 1, relief))[..., None])
    return dict(color=c, metal=np.ones_like(x), rough=mix(0.5, g["rough"], k), height=0.32 * relief + g["height"])


def silk(across, along, over, seed):
    """Woven silk ribbon: cords side by side, each a row of slanted stitches."""
    cord = (across + 1) * 4
    stitch = np.sin(along * 2 * np.pi / 1.15 + np.floor(cord) * np.pi)
    groove = np.abs(np.sin(across * np.pi * 4)) ** 0.5
    fade = n3(along / 9, across * 3, seed)
    k = 0.42 + 0.15 * stitch * groove + 0.16 * fade + 0.2 * over
    c = tint(k, SILK, SILK_LIGHT)
    c = tint((1 - groove) * 0.75, c, SILK_DARK)
    return c, 0.58 + 0.1 * (1 - groove) - 0.06 * over


def pebbles(x, y, gap, seed=0):
    """Ray skin: packed round nodules of many sizes. Height 0..1 and how deep in a gap."""
    lo, hi = np.array([x.min(), y.min()]) - gap, np.array([x.max(), y.max()]) + gap
    gx, gy = np.meshgrid(np.arange(lo[0], hi[0], gap), np.arange(lo[1], hi[1], gap * 0.866))
    gx = gx + (np.arange(gx.shape[0]) % 2)[:, None] * gap / 2
    pts = np.stack([gx.ravel(), gy.ravel()], -1) + np.random.default_rng(seed).uniform(-0.27, 0.27, (gx.size, 2)) * gap
    d, _ = cKDTree(pts).query(np.stack([x, y], -1), k=2)
    k = np.clip((d[:, 1] - d[:, 0]) / gap * 1.7, 0, 1)
    return np.sqrt(1 - (1 - k) ** 2)


# ------------------------------------------------------------------ the paints
# Each takes the formula numbers (see build.py) and returns colour (sRGB), metal, rough, and either a
# height (mm) over the mesh or the finished surface's true normal. `cavity` darkens corners; where `open`
# is set the baked occlusion is ignored (two parts meeting flush would shade each other's edge).

def steel(q, n, p):
    """The katana's blade."""
    t, k, band = q[:, 0], q[:, 1], np.round(q[:, 2]).astype(int)
    e = 0.02
    at = lambda t, k: S.strip_point("katana", t, band, k)[0]
    du = at(np.clip(t + e, 0, S.TIP), k) - at(np.clip(t - e, 0, S.TIP), k)
    dv = at(t, np.clip(k + e, 0, 1)) - at(t, np.clip(k - e, 0, 1))
    true = np.cross(du, dv)
    true *= np.sign(np.einsum("ij,ij->i", true, n) + 1e-12)[:, None]
    size = np.linalg.norm(true, axis=1, keepdims=True)
    true = np.where(size > 1e-9, true / np.maximum(size, 1e-9), n)
    lines = S.katana_lines(t)
    r = S.strip_point("katana", t, band, k)[1]
    top, edge, ridge = lines[1][0], lines[4][0], lines[2][0]
    up = r - edge
    point = smooth(S.TIP - S.KISSAKI - 0.12, S.TIP - S.KISSAKI + 0.12, t)

    # The folded grain of the steel, long and flowing.
    grain = n3(t / 11, r / 1.1 + 0.8 * n3(t / 30, r / 6, 9), 3, 4)
    pores = n3(t / 2.2, r / 0.45, 5, 2)
    color = tint(0.5 + 0.55 * grain + 0.18 * pores, rgb(0.43, 0.455, 0.475), rgb(0.60, 0.62, 0.635))
    rough = 0.17 + 0.045 * grain + 0.025 * pores
    # The hamon: frosted hard steel along the edge, its border a bright, misty, sparkling line.
    reach = S.temper(t) + 0.5 * n3(t / 1.7, r * 0 + 2, 11, 3)
    s = up - reach
    s = np.where(t > S.TIP - 9, np.minimum(s, top - 2.4 - r), s)
    frost = smooth(0.55, -0.35, s)
    mist = np.exp(-np.maximum(s, 0) / 1.5) * (0.65 + 0.35 * n3(t / 0.8, r / 0.8, 12, 3))
    nioi = np.exp(-(s / 0.42) ** 2)
    sparkle = np.clip(n3(t / 0.33, r / 0.33, 13, 1) - 0.45, 0, 1) * np.exp(-(s / 1.4) ** 2) * 1.6
    legs = np.clip(n3(t / 0.7, r / 5, 14, 2), 0, 1) * smooth(-5.5, -0.5, s) * frost
    # The faintest breath of jade above the line: all that is left of the old green blade.
    jade = np.exp(-np.maximum(s, 0) / 7) * (1 - frost)
    color = color * (1 - jade[:, None] * rgb(0.085, 0.0, 0.03))
    color = tint(0.5 * mist * (1 - frost), color, rgb(0.84, 0.87, 0.87))
    color = tint(frost * 0.92, color, rgb(0.80, 0.82, 0.825) * (1 + 0.05 * pores)[:, None])
    color = tint(nioi * 0.8 + sparkle + legs * 0.35, color, rgb(0.97, 0.98, 0.98))
    rough = mix(rough, 0.34 + 0.03 * pores, frost)
    rough = mix(rough, 0.3, np.clip(nioi, 0, 1))
    # Above the ridge the steel is burnished to a dark mirror; the groove is burnished too.
    flat = band <= 1
    burnish = n3(t / 40, r / 0.22, 21, 2)
    color = np.where(flat[:, None], tint(0.5 + 0.4 * burnish, rgb(0.50, 0.525, 0.55), rgb(0.60, 0.62, 0.64)), color)
    rough = np.where(flat, 0.10 + 0.035 * burnish, rough)
    sink = S.katana_hollow(t, r, band)
    in_groove = (band == 1) * smooth(-0.04, -0.4, sink)
    color = color * (1 - 0.22 * in_groove)[:, None]
    # The point is polished crosswise, softer, and set off by the yokote line.
    cross = n3(t / 0.25, r / 9, 23, 2)
    tip = point * (band >= 2)
    rough = mix(rough, 0.3 + 0.04 * cross, tip * (1 - frost * 0.6))
    color = tint(tip * 0.35, color, rgb(0.74, 0.76, 0.77))
    yokote = line(t - (S.TIP - S.KISSAKI), 0.12, 0.2) * (band >= 2)
    # Worked edges catch the light.
    ridge_line = line(r - ridge, 0.1, 0.22) * (band <= 2)
    spine_line = line(r - top, 0.08, 0.2)
    bright = np.clip(ridge_line + spine_line * 0.7 + yokote * 0.8 + smooth(0.5, 0.05, up) * 0.8, 0, 1)
    color = tint(bright * 0.85, color, rgb(0.93, 0.94, 0.95))
    rough = mix(rough, 0.2, bright)
    # Polishing scratches: they only show as the light slides along the blade.
    streak = n3(t / 60, r / 0.16, 31, 2) * np.where(flat, 0.012, 0.02) + n3(t / 25, r / 1.8, 32, 2) * 0.012
    true = true + streak[:, None] * np.array([0, 1.0, 0]) + (0.02 * cross * tip)[:, None] * np.array([0, 0, 1.0])
    cavity = 1 - 0.35 * in_groove * smooth(0.0, -0.6, sink)
    return dict(color=color, metal=np.full_like(t, STEEL), rough=rough, normal=true, cavity=cavity)


def habaki(q, n, p):
    d, a, h = q.T
    g = gold(a, d, 2, 0.25)
    # Cat-scratch filing: fine slanted rays, between a plain border and the polished lip.
    field = smooth(1.6, 2.6, d) * smooth(29.4, 28.2, d)
    ray = np.abs((d * 0.55 + h * 0.95 + 0.25 * np.sin(d / 3)) / 1.05 % 1 - 0.5) * 2
    cut = smooth(0.34, 0.0, ray) * field
    border = line(d - 2.1, 0.12, 0.2) + line(d - 28.8, 0.16, 0.2)
    c = g["color"] * (1 - 0.5 * cut - 0.45 * np.clip(border, 0, 1))[:, None]
    c = tint(smooth(29.5, 31.5, d) * 0.4, c, rgb(1, 0.9, 0.66))
    return dict(color=c, metal=g["metal"], rough=np.clip(g["rough"] + 0.12 * cut - 0.05 * smooth(29, 31, d), 0.14, 1), height=g["height"] - 0.09 * cut - 0.12 * border)


def guard(q, n, p):
    x, y = q[:, 0], q[:, 1]
    a, r = np.arctan2(y, x), np.hypot(x, y)
    outer = S.guard_radius(a) - r
    d = np.min([S.polygon_distance(np.stack([x, y], -1), h) for h in S.guard_openings(16)], 0)
    seat = np.hypot(x / S.SEPPA[0], y / S.SEPPA[1]) - 1
    rim = smooth(4.3, 3.7, outer)
    lips = smooth(1.75, 1.35, d)
    centre = smooth(0.27, 0.22, seat)
    # In each lobe a crest of rising waves, and drops of spray thrown up between them.
    lobe = np.round(a / (np.pi / 2)) * np.pi / 2
    along, side = x * np.cos(lobe) + y * np.sin(lobe), -x * np.sin(lobe) + y * np.cos(lobe)
    base = np.where(np.abs(np.sin(lobe)) > 0.5, 27.0, 19.0)
    waves = scallops(side + 0.2, along - base + 40, 5.6)
    keep = smooth(1.75, 2.3, d) * smooth(4.3, 4.9, outer) * smooth(0.27, 0.33, seat)
    relief = np.maximum.reduce([rim, lips, centre * 0.9, waves * keep])
    out = inlay(x, y, relief, 5)
    grit = pebbles(x, y, 0.85, 8)
    ground = (1 - smooth(0.2, 0.5, relief))
    out["color"] = out["color"] * (1 - 0.45 * ground * (1 - grit))[:, None]
    out["height"] = out["height"] + 0.10 * grit * ground
    # A fine engraved line inside the rim.
    groove = line(outer - 2.6, 0.14, 0.18) * rim
    out["color"] = out["color"] * (1 - 0.6 * groove)[:, None]
    out["height"] = out["height"] - 0.12 * groove
    out["cavity"] = 1 - 0.45 * ground * smooth(1.6, 0.0, np.minimum(np.minimum(outer - 3.9, d - 1.4), 3))
    return out


def rim(q, n, p):
    a = np.arctan2(q[:, 1], q[:, 0]) * 42
    out = gold(a, q[:, 2], 6, 0.28)
    dent = n3(a / 2.2, q[:, 2] / 2.2, 7, 2)
    out["height"] = out["height"] + 0.05 * dent
    out["color"] = out["color"] * (0.95 + 0.08 * dent)[:, None]
    return out


def seppa(q, n, p):
    out = gold(q[:, 0], q[:, 1], 12, 0.3)
    out["color"] = tint(np.full(len(q), 0.45), out["color"], rgb(0.66, 0.43, 0.24))
    ribs = 0.5 + 0.5 * np.sin(q[:, 0] * 2 * np.pi / 0.9)
    edge = np.abs(n[:, 2]) < 0.5
    out["color"] = out["color"] * (1 - 0.4 * (1 - ribs) * edge)[:, None]
    return out


def crested(x, s, length, seed, scale=4.4, border=2.0):
    """A fitting's band of wave crests between two plain gold borders; `s` runs across it."""
    edge = np.minimum(s, length - s)
    field = smooth(border + 0.15, border + 0.45, edge)
    relief = np.maximum(scallops(x, s, scale) * field, 1 - smooth(border - 0.35, border, edge))
    return inlay(x, s, relief, seed), relief


def fuchi(q, n, p):
    out, _ = crested(q[:, 0], q[:, 1] - 0.6, 12.4, 21, 3.9, 1.9)
    return out


def kashira(q, n, p):
    out, _ = crested(q[:, 0], q[:, 1] - 3.2, 11.6, 22, 3.9, 1.7)
    return out


def cap(q, n, p):
    """The pommel's end: wave crests inside a plain gold border."""
    x, y = q[:, 0], q[:, 1]
    in_ = 1 - np.hypot(x / 8.5, y / 12.5)
    relief = np.maximum(scallops(x, y + 40, 3.6) * smooth(0.16, 0.2, in_), smooth(0.15, 0.11, in_))
    return inlay(x, y, relief, 23)


def wrapped(q, n, p):
    """The handle: silk over ray skin, a gold ornament caught under it."""
    v, z = np.clip(q[:, 0], -1, 1), q[:, 1]
    e, ez = 0.0009, 0.03
    at = lambda v, z: S.handle_point(v, z, S.wrap(v, z)[0])
    x = v * S.HANDLE_ROUND / 2
    gap = 1.45
    grit = pebbles(z, x, gap, 3)
    h, kind, across, along = S.wrap(v, z)
    true = np.cross(at(v, z + ez) - at(v, z - ez), at(np.clip(v + e, -1, 1), z) - at(np.clip(v - e, -1, 1), z))
    true *= np.sign(np.einsum("ij,ij->i", true, n) + 1e-12)[:, None]
    true /= np.maximum(np.linalg.norm(true, axis=1, keepdims=True), 1e-9)
    over = smooth(1.5, 2.6, h)
    c_silk, r_silk = silk(across, along, over, 40)
    edge = smooth(0.72, 0.98, np.abs(across))
    c_silk = c_silk * (1 - 0.42 * edge * (1 - 0.5 * over))[:, None]
    skin = tint(grit, rgb(0.40, 0.34, 0.25), rgb(0.87, 0.835, 0.74)) * (0.94 + 0.08 * n3(z / 5, x / 5, 41))[:, None]
    m = gold(z, x, 42, 0.26)
    worn = smooth(0.5, 2.0, h)
    c_gold = tint(worn, GOLD_DEEP * 0.55, m["color"])
    is_silk, is_gold = kind == 1, kind == 2
    color = np.where(is_silk[:, None], c_silk, np.where(is_gold[:, None], c_gold, skin))
    rough = np.where(is_silk, r_silk, np.where(is_gold, m["rough"], 0.42 - 0.1 * grit))
    return dict(color=color, metal=is_gold * 1.0, rough=rough, normal=true, height=np.where(kind == 0, 0.22 * grit, 0), depth=h)


def lacquer(v, d, x):
    """Black-blue lacquer, deep and glossy, dusted with gold and drawn over with waves."""
    cloud = n3(d / 60, x / 25, 50)
    color = tint(0.5 + 0.5 * cloud, rgb(0.055, 0.075, 0.15), rgb(0.075, 0.115, 0.235))
    rough = 0.13 + 0.03 * n3(d / 3, x / 3, 51)
    metal = np.zeros_like(d)
    # Long waves in raised gold, swelling and thinning, breaking into spray down the scabbard's length.
    swell = 0.55 + 0.45 * np.sin(d / 47 + 0.8)
    stream = x / 7.2 + 0.95 * np.sin(d / 33 + 0.6 * np.sin(d / 71)) + 0.35 * np.sin(d / 12.5 + x / 9)
    f = np.abs(stream - np.round(stream))
    band = np.exp(-((x + 9 - 7 * np.sin(d / 85 + 1.2)) / 11) ** 2)
    ends = smooth(196, 250, d) * smooth(700, 610, d)
    width = 0.085 * swell * band * ends
    drawn = smooth(width + 0.022, width, f) * smooth(0.012, 0.03, width)
    grain = noise(np.stack([d / 0.75, x / 0.75, 0 * d + 3.3], -1), 52)
    near = np.exp(-(np.maximum(f - width, 0) / 0.16) ** 2) * band * ends
    # Gold dust: thick only where it settles against the fittings and along the drawn waves.
    settle = np.maximum(np.exp(-np.abs(d - 13) / 9.0), np.exp(-np.maximum(736 - d, 0) / 45.0)) + 0.35 * np.exp(-np.abs(d - 184) / 16.0)
    thick = np.clip(0.16 * near + 0.75 * settle * (0.75 + 0.5 * cloud), 0, 1)
    dust = smooth(0.80 - 0.55 * thick, 0.92 - 0.55 * thick, grain) * smooth(0.015, 0.08, thick)
    g = np.clip(np.maximum(drawn, dust * 0.9), 0, 1)
    color = tint(g, color, mix(GOLD, GOLD_DEEP, 0.18))
    return color, np.where(g > 0.5, 1.0, 0) * smooth(0.3, 0.7, g), mix(rough, 0.3, g), 0.07 * drawn


def sheath(q, n, p):
    v, d = q[:, 0] / (S.HANDLE_ROUND / 2), -q[:, 2]
    x = v * 37.0
    c, metal, rough, height = lacquer(v, d, x)
    cavity = np.ones_like(d)
    # Gold at both ends and the ring: borders plain, wave crests between.
    for lo, hi, scale, border, seed in ((-1, 13.05, 4.1, 2.3, 61), (125.4, 132.6, 2.2, 1.5, 62), (736.0, S.SHEATH + 1, 5.2, 2.6, 63)):
        on = (d > lo) & (d < hi)
        g, _ = crested(x[on], (d - lo)[on], hi - lo if seed != 63 else 60.0, seed, scale, border)
        c[on], metal[on], rough[on], height[on] = g["color"], g["metal"], g["rough"], g["height"]
        near = np.minimum(np.abs(d - lo), np.abs(d - hi))
        cavity = np.where(~on & (lo > 0), np.minimum(cavity, 0.45 + 0.55 * smooth(0, 3, near)), cavity)
    # The cord, wound on side by side.
    lo, hi = S.CORD
    on = (d > lo) & (d < hi)
    turn = (d[on] - lo + 1.2 * v[on]) / ((hi - lo) / 5)
    across = (turn % 1) * 2 - 1
    cc, rr = braid(across, x[on] + np.floor(turn) * 3.1, 64)
    c[on], metal[on], rough[on] = cc, 0, rr
    height[on] = 0.95 * np.sqrt(np.clip(1 - np.abs(across) ** 3.2, 0, 1)) + 0.1 * np.abs(np.sin(across * np.pi * 2.5))
    cavity[on] = 0.35 + 0.65 * smooth(1.0, 0.62, np.abs(across))
    return dict(color=c, metal=metal, rough=rough, height=height, cavity=cavity)


def braid(across, along, seed):
    """Flat braided cord: chevrons meeting down the middle, with a thread of gold."""
    chevron = (along + np.abs(across) * 2.4) / 1.7
    strand = np.abs(chevron % 1 - 0.5) * 2
    k = 0.35 + 0.5 * smooth(0.0, 0.8, strand) + 0.12 * n3(along / 4, across * 2, seed)
    c = tint(k, SILK, SILK_LIGHT)
    c = tint(smooth(0.3, 0.0, strand) * 0.8, c, SILK_DARK)
    fleck = (np.floor(chevron) % 4 == 0) & (np.abs(np.abs(across) - 0.42) < 0.2)
    c = np.where(fleck[:, None], tint(smooth(0.1, 0.7, strand), SILK_DARK, rgb(0.80, 0.62, 0.30)), c)
    return c, np.full(len(across), 0.6)


def lip(q, n, p):
    """The mouth: a gold ring round polished black horn."""
    x, s, z = q.T
    d = s  # along the profile: over the lip, across the face, into the opening
    g = gold(x, d, 71, 0.24)
    horn = tint(0.5 + 0.6 * n3(x / 14, d / 1.2, 72), rgb(0.075, 0.06, 0.05), rgb(0.15, 0.115, 0.085))
    k = smooth(4.4, 4.1, d)
    groove = line(d - 4.25, 0.14, 0.2)
    c = tint(k, horn, g["color"]) * (1 - 0.7 * groove)[:, None]
    return dict(color=c, metal=k, rough=mix(0.2 + 0.05 * n3(x / 3, d, 73), g["rough"], k), height=-0.15 * groove)


def inside(q, n, p):
    deep = -q[:, 2]
    # The rim of the opening is horn, rubbed pale by the blade's coming and going.
    worn = smooth(1.6, 0.2, deep)
    c = rgb(0.16, 0.11, 0.075) * (np.exp(-np.maximum(deep, 0) / 7.0) * (0.85 + 0.3 * n3(deep / 12, q[:, 0] / 1.5, 74)))[:, None]
    c = tint(worn * 0.8, c, rgb(0.30, 0.225, 0.155))
    return dict(color=c, metal=np.zeros(len(q)), rough=mix(0.95, 0.35, worn), height=np.zeros(len(q)), cavity=np.exp(-np.maximum(deep, 0) / 9.0))


def kurigata(q, n, p):
    a, b = q[:, 0], q[:, 1]
    out = dict(color=np.broadcast_to(rgb(0.045, 0.055, 0.10), (len(q), 3)).copy(), metal=np.zeros(len(q)), rough=np.full(len(q), 0.13), height=np.zeros(len(q)))
    # Gold eyelets where the cord goes through, either end.
    e = np.minimum(np.abs(a), np.pi - np.abs(a))
    r = np.hypot(e / 0.55, (b - 0.1) / 0.5)
    ring = smooth(1.25, 1.1, r)
    g = gold(a * 8, b * 8, 81)
    out["color"] = tint(ring, out["color"], g["color"] * (0.25 + 0.75 * smooth(0.45, 0.6, r))[:, None])
    out["metal"], out["rough"] = ring, mix(out["rough"], g["rough"], ring)
    foot = smooth(-0.55, -0.7, b)
    out["color"] = tint(foot, out["color"], g["color"])
    out["metal"] = np.maximum(out["metal"], foot)
    return out


def tail(q, n, p):
    d, x, left = q.T
    c, r = braid(np.clip(x / 4.4, -1, 1), d, 82)
    tip = smooth(10.2, 9.8, left)
    g = gold(d, x, 83)
    bands = line(left - 9.2, 0.4, 0.2) + line(left - 7.4, 0.3, 0.2)
    c = tint(tip, c * (1 - 0.35 * smooth(0.6, 1.0, np.abs(x) / 4.4))[:, None], g["color"] * (1 - 0.5 * np.clip(bands, 0, 1))[:, None])
    return dict(color=c, metal=tip, rough=mix(r, g["rough"], tip), height=(1 - tip) * 0.16 * np.abs(np.sin((d + np.abs(x) * 0.55) * np.pi / 1.7)))


# ------------------------------------------------------------------ the butterfly knife

BARE = rgb(0.70, 0.71, 0.72)
COAT = rgb(0.205, 0.212, 0.23)
BRONZE, BRONZE_DEEP = rgb(0.80, 0.585, 0.375), rgb(0.55, 0.36, 0.22)


def edge(q, n, p):
    """The knife's blade: ground, satin finished and honed."""
    t, k, band = q[:, 0], q[:, 1], np.round(q[:, 2]).astype(int)
    e = 0.02
    at = lambda t, k: S.strip_point("knife", t, band, k)[0]
    true = np.cross(at(np.clip(t + e, 0, S.REACH), k) - at(np.clip(t - e, 0, S.REACH), k), at(t, np.clip(k + e, 0, 1)) - at(t, np.clip(k - e, 0, 1)))
    true *= np.sign(np.einsum("ij,ij->i", true, n) + 1e-12)[:, None]
    size = np.linalg.norm(true, axis=1, keepdims=True)
    true = np.where(size > 1e-9, true / np.maximum(size, 1e-9), n)
    y = S.strip_point("knife", t, band, k)[1]
    L = S.knife_lines(t)
    cloud = n3(t / 22, y / 9, 101)
    # Satin along the flats, the wheel's marks square to the edge on the bevels.
    long = n3(t / 34, y / 0.13, 102, 2)
    cross = n3((t + 0.12 * y) / 0.17, y / 26, 103, 2)
    is_flat, is_grind, is_hone, is_swedge = band == 2, band == 3, band == 4, band == 1
    color = np.where(is_flat[:, None], tint(0.5 + 0.35 * long + 0.2 * cloud, rgb(0.35, 0.36, 0.375), rgb(0.46, 0.47, 0.485)),
                     tint(0.5 + 0.35 * cross + 0.25 * cloud, rgb(0.69, 0.70, 0.71), rgb(0.82, 0.825, 0.83)))
    rough = np.where(is_flat, 0.33 + 0.05 * long, 0.19 + 0.04 * cross) + 0.03 * cloud
    rough = np.where(is_swedge, 0.17 + 0.03 * cross, np.where(is_hone, 0.13, rough))
    color = np.where(is_hone[:, None], rgb(0.90, 0.91, 0.92), np.where(is_swedge[:, None], rgb(0.80, 0.81, 0.82), color))
    groove = (band == 2) * smooth(-0.03, -0.3, S.knife_hollow(t, y, band))
    color = color * (1 - 0.35 * groove)[:, None]
    # Every grind line is crisp and bright.
    lines = np.max([line(y - L[i][0], 0.05, 0.13) for i in (2, 3, 4)], 0) * (t > 5)
    color = tint(lines * 0.8, color, rgb(0.95, 0.955, 0.96))
    rough = mix(rough, 0.18, lines)
    sway = np.where(is_flat, 0.018 * long, 0)[:, None] * np.array([0, 1.0, 0]) + np.where(is_grind | is_swedge, 0.03 * cross, 0)[:, None] * np.array([0, 0, 1.0])
    return dict(color=color, metal=np.full_like(t, STEEL), rough=np.clip(rough, 0.1, 1), normal=true + sway, cavity=1 - 0.4 * groove, open=t < 1.5)


def tang(q, n, p):
    u, y, x = q.T
    r = np.hypot(u, np.abs(y) - S.ASIDE)
    # The blade's own finish runs on across the joint.
    t = S.HEEL - S.PIN - u
    long, cloud = n3(t / 34, y / 0.13, 102, 2), n3(t / 22, y / 9, 101)
    turned = n3(r / 0.16, np.arctan2(np.abs(y) - S.ASIDE, u) * 1.2, 111, 2)
    boss = smooth(8.4, 6.6, r)
    color = tint(0.5 + 0.35 * mix(long, turned, boss) + 0.2 * cloud, rgb(0.35, 0.36, 0.375), rgb(0.46, 0.47, 0.485))
    # Rubbed darker where the handles turn on it.
    color = color * (1 - 0.18 * boss)[:, None]
    chamfer = smooth(0.93, 0.8, np.abs(n[:, 0]))
    color = tint(chamfer * 0.7, color, rgb(0.88, 0.89, 0.9))
    return dict(color=color, metal=np.full_like(u, STEEL), rough=np.clip(0.33 + 0.05 * long + 0.03 * cloud + 0.05 * boss - 0.1 * chamfer, 0.1, 1), height=0.004 * mix(long, turned, boss), open=u < S.HEEL - S.PIN + 1.5)


def outlines(u, w):
    """Distance in from the handle's outline and out from its cut-outs."""
    pts = np.stack([u, w], -1)
    rim = -S.polygon_distance(pts, S.rounded(S.HANDLE_OUTLINE, S.HANDLE_ROUND_OFF, 4))
    slots = np.min([S.polygon_distance(pts, S.slot_outline(a, b, 4)) for a, b in S.SLOTS] + [np.hypot(u - S.HOLE[0], w - S.HOLE[1]) - S.HOLE[2]], 0)
    return rim, slots


def coat(u, w, seed=120):
    """Bead-blasted, hard-anodised near-black, rubbed a little by handling."""
    grain = noise(np.stack([u / 0.22, w / 0.22, 0 * u + 1.7], -1), seed)
    cloud = n3(u / 17, w / 9, seed + 1)
    color = COAT * (1 + 0.10 * grain + 0.16 * cloud)[:, None]
    return color, 0.44 + 0.05 * cloud + 0.03 * grain, 0.008 * grain, cloud


def side(q, n, p):
    """A handle's outer face."""
    u, w, x = q.T
    rim_in, slot_out = outlines(u, w)
    color, rough, height, cloud = coat(u, w)
    metal = np.full_like(u, 0.92)
    # Milled grips between the windows: fine slanted cuts, kept clear of every edge.
    free = np.minimum(rim_in - 2.1, slot_out - 1.5)
    field = smooth(0.0, 0.25, free) * smooth(24, 26, u) * smooth(166, 164, u)
    cut = np.abs(((u - w * S.SLOT_LEAN / (2 * S.SLOT_HALF) * 1.0) / 1.55) % 1 - 0.5) * 2
    dig = smooth(0.46, 0.2, cut) * field
    height = height - 0.16 * dig
    color = color * (1 - 0.42 * dig)[:, None]
    color = tint(field * smooth(0.6, 0.95, cut) * 0.16, color, BARE)
    # A hairline runs round inside the outline, cut through the coating to the bronze below.
    hair = line(rim_in - 1.35, 0.13, 0.14)
    color = tint(hair * 0.95, color, BRONZE)
    rough = mix(rough, 0.3, hair)
    height = height - 0.05 * hair
    # Edges are chamfered after coating, so they show bright metal, a little ragged from use.
    chamfer = smooth(0.95, 0.86, np.abs(n[:, 0]))
    ragged = n3(u / 1.6, w / 1.6, 131, 3)
    worn = np.clip(chamfer + smooth(0.55, 0.0, np.minimum(rim_in, slot_out)) * smooth(0.0, 0.5, ragged) * 0.8, 0, 1)
    color = tint(worn * 0.92, color, BARE)
    rough = mix(rough, 0.24, worn)
    # Handling: long faint scuffs, mostly toward the tail.
    scuff = smooth(0.52, 0.75, n3(u / 13 + w / 5, w / 0.5 - u / 9, 132, 2)) * (0.3 + 0.5 * smooth(60, 200, u))
    color = tint(scuff * 0.28, color, BARE)
    for su, sw in S.SCREWS:
        color, rough, metal, height = screw(u - su, w - sw, 2.5, color, rough, metal, height)
    # Turned recess round the pin.
    r = np.hypot(u, w - S.ASIDE)
    ring = smooth(6.3, 6.1, r)
    marks = n3(r / 0.14, np.arctan2(w - S.ASIDE, u), 133, 2)
    color = tint(ring, color, COAT * (1.15 + 0.35 * marks)[:, None])
    return dict(color=color, metal=metal, rough=np.clip(rough, 0.1, 1), height=height)


def screw(x, y, radius, color, rough, metal, height):
    """A flush bronze screw with a six-lobed socket, in a chamfered seat."""
    r, a = np.hypot(x, y), np.arctan2(y, x)
    seat = smooth(radius + 0.55, radius + 0.35, r)
    head = smooth(radius + 0.05, radius - 0.12, r)
    socket = smooth(0.12, -0.08, r - radius * (0.44 + 0.075 * np.cos(6 * a)))
    turned = n3(r / 0.12, a, 141, 2)
    c = tint(0.5 + 0.4 * turned, BRONZE_DEEP, BRONZE)
    color = tint(seat, color, rgb(0.03, 0.03, 0.035))
    color = tint(head, color, c)
    color = tint(socket, color, rgb(0.05, 0.035, 0.025))
    return color, mix(rough, 0.28, head * (1 - socket)), metal, height - 0.35 * seat * (1 - head) - 0.5 * socket * head


def back(q, n, p):
    u, w, x = q.T
    x = p[:, 0]
    color, rough, height, cloud = coat(u, x, 150)
    # Jimping for the thumb near the pin, and the hairline carried round.
    near = smooth(12, 14, u) * smooth(46, 44, u)
    notch = smooth(0.5, 0.2, np.abs((u / 2.0) % 1 - 0.5) * 2) * near * smooth(4.9, 4.4, np.abs(x))
    height = height - 0.4 * notch
    color = color * (1 - 0.5 * notch)[:, None]
    spine = line(np.abs(x) - 1.2, 0.12, 0.14) * smooth(50, 52, u)
    color = tint(spine, color, BRONZE)
    chamfer = np.maximum(smooth(0.95, 0.86, np.abs(n[:, 1])), smooth(5.25, 5.5, np.abs(x)))
    color = tint(chamfer * 0.9, color, BARE)
    return dict(color=color, metal=np.full_like(u, 0.92), rough=np.clip(mix(rough, 0.24, chamfer), 0.1, 1), height=height)


def cut(q, n, p):
    """The walls of the cut-outs and the channel: bronze, machined after the coating."""
    u, w, x = q.T
    lines = n3(u / 9, x / 0.14, 160, 2)
    # Two halves share this strip, so it must not depend on where along the handle it is.
    c = tint(0.45 + 0.4 * lines, BRONZE_DEEP, BRONZE)
    deep = smooth(3.4, 1.9, x)
    return dict(color=c * (1 - 0.72 * deep)[:, None], metal=np.ones_like(u), rough=0.33 + 0.06 * lines, height=0.01 * lines, cavity=1 - 0.6 * deep)


def knife_cap(q, n, p):
    x, y, big = q.T
    r, a = np.hypot(x, y), np.arctan2(y, x)
    turned = n3(r / 0.13, a * 1.5, 170, 2)
    color = tint(0.5 + 0.35 * turned, BRONZE_DEEP * 1.1, BRONZE)
    rough = 0.25 + 0.05 * turned
    # Polished steel in a bronze collar, with a broad six-lobed socket.
    color = tint(smooth(4.35, 4.2, r), color, tint(0.5 + 0.4 * turned, rgb(0.62, 0.63, 0.645), rgb(0.76, 0.77, 0.78)))
    groove = line(r - 4.3, 0.16, 0.14)
    socket = smooth(0.14, -0.1, r - (2.15 + 0.34 * np.cos(6 * a)))
    color = color * (1 - 0.8 * groove)[:, None]
    color = tint(socket, color, rgb(0.07, 0.07, 0.075))
    return dict(color=color, metal=np.ones_like(x), rough=mix(rough, 0.45, socket), height=-0.18 * groove - 0.7 * socket)


def stop(q, n, p):
    r = np.hypot(q[:, 0], q[:, 1])
    turned = n3(r / 0.12, np.arctan2(q[:, 1], q[:, 0]), 180, 2)
    c = tint(0.5 + 0.4 * turned, rgb(0.72, 0.73, 0.74), rgb(0.84, 0.85, 0.86))
    return dict(color=c, metal=np.ones_like(r), rough=0.18 + 0.04 * turned, height=0 * r)


def latch(q, n, p):
    x, y = p[:, 0], p[:, 1]
    long = n3(y / 20, x / 0.14, 190, 2)
    c = tint(0.5 + 0.4 * long, BRONZE_DEEP, BRONZE)
    return dict(color=c, metal=np.ones_like(x), rough=0.27 + 0.05 * long, height=0.004 * long)


PAINTS = {
    "katana": dict(steel=steel, habaki=habaki, guard=guard, rim=rim, seppa=seppa, fuchi=fuchi, kashira=kashira, cap=cap, wrap=wrapped),
    "scabbard": dict(upper=sheath, lower=sheath, lip=lip, inside=inside, kurigata=kurigata, tail=tail),
    "knife": dict(edge=edge, tang=tang, side=side, back=back, cut=cut, cap=knife_cap, stop=stop, latch=latch),
}


# ------------------------------------------------------------------ to textures

def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def finish(work, atlas, parts):
    w, h = B.SIZE[atlas]
    paint, field, names = raster(parts, (w, h))
    q, n, p, pu, pv = field[..., :3], unit(field[..., 3:6]), field[..., 6:9], field[..., 9:12], field[..., 12:15]
    shape = paint.shape
    color, metal, rough = np.zeros((*shape, 3), np.float32), np.zeros(shape, np.float32), np.ones(shape, np.float32)
    cavity, true, flush = np.ones(shape, np.float32), n.copy(), np.zeros(shape, bool)
    for i, name in enumerate(names):
        on = paint == i
        out = PAINTS[atlas][name](q[on].astype(float), n[on].astype(float), p[on].astype(float))
        color[on], metal[on], rough[on] = np.clip(out["color"], 0, 1), out["metal"], out["rough"]
        cavity[on], flush[on] = out.get("cavity", 1), out.get("open", False)
        if "normal" in out:
            true[on] = unit(out["normal"])
        # Everything below works on whole areas: outside the paint its nearest value carries on.
        ys, xs = np.nonzero(on)
        y0, y1, x0, x1 = max(ys.min() - 4, 0), ys.max() + 5, max(xs.min() - 4, 0), xs.max() + 5
        box = (slice(y0, y1), slice(x0, x1))
        near = distance_transform_edt(~on[box], return_distances=False, return_indices=True)
        if "depth" in out:
            deep = np.zeros(shape, np.float32)
            deep[on] = out["depth"]
            d = deep[box][tuple(near)]
            # The wrap shades its own hollows: how far each texel lies below what surrounds it.
            shade = np.clip((gaussian_filter(d, 7 * FINE) - d) * 0.55 + (gaussian_filter(d, 2.2 * FINE) - d) * 0.55, 0, 0.8)
            cavity[box] = np.where(on[box], cavity[box] * (1 - shade), cavity[box])
        if "height" in out:
            high = np.zeros(shape, np.float32)
            high[on] = out["height"]
            dy, dx = np.gradient(high[box][tuple(near)])
            a, b, base = pu[box], pv[box], true[box]
            aa, ab, bb = (a * a).sum(-1), (a * b).sum(-1), (b * b).sum(-1)
            det = np.maximum(aa * bb - ab * ab, 1e-9)
            slope = ((dx * bb - dy * ab) / det)[..., None] * a + ((dy * aa - dx * ab) / det)[..., None] * b
            size = np.linalg.norm(slope, axis=-1, keepdims=True)
            slope = slope / np.maximum(size, 1e-9) * np.tanh(size / 1.4) * 1.4
            true[box] = np.where(on[box][..., None], unit(base - slope), base)

    # Into the frame three.js builds at every pixel from the texture's own directions (it reads
    # normal maps that way when a model brings no tangents), its green axis pointing up the picture.
    turn = np.sign(np.einsum("...i,...i", np.cross(pu, pv), n))[..., None]
    T, D = turn * np.cross(pv, n), -turn * np.cross(n, pu)
    scale = 1 / np.sqrt(np.maximum(np.maximum((T * T).sum(-1), (D * D).sum(-1)), 1e-12))[..., None]
    T, D = T * scale, D * scale
    up = (true * n).sum(-1)
    flat = true - up[..., None] * n
    tt, td, dd = (T * T).sum(-1), (T * D).sum(-1), (D * D).sum(-1)
    ft, fd = (flat * T).sum(-1), (flat * D).sum(-1)
    det = np.maximum(tt * dd - td * td, 1e-6)
    local = unit(np.stack([(ft * dd - fd * td) / det, (fd * tt - ft * td) / det, np.maximum(up, 0.12)], -1))
    local[paint < 0] = [0, 0, 1]

    ao = np.load(f"{work}/{atlas}_ao.npy")
    ao = np.repeat(np.repeat(ao, FINE, 0), FINE, 1)
    shadow = np.where(flush, 1, np.clip(ao, 0, 1)) * cavity
    # Grime settles where little light reaches; it colours the surface a touch as well.
    color = color * (0.78 + 0.22 * np.clip(shadow * 1.15, 0, 1))[..., None]

    on = paint >= 0

    def shrink(a):
        """Averages the fine texels, counting only painted ones, and spreads the result past the edges."""
        a = a.reshape(shape[0], shape[1], -1)
        weight = on.reshape(h, FINE, w, FINE).sum((1, 3))
        small = (a * on[..., None]).reshape(h, FINE, w, FINE, -1).sum((1, 3)) / np.maximum(weight, 1)[..., None]
        near = distance_transform_edt(weight == 0, return_distances=False, return_indices=True)
        return small[tuple(near)]

    linear = np.where(color <= 0.04045, color / 12.92, ((color + 0.055) / 1.055) ** 2.4)
    base = shrink(linear)
    base = np.where(base <= 0.0031308, base * 12.92, 1.055 * np.maximum(base, 1e-6) ** (1 / 2.4) - 0.055)
    normal = shrink(local)
    # Where fine normals disagree the average is short: the surface is really rougher there.
    length = np.clip(np.linalg.norm(normal, axis=-1), 0.05, 1)
    normal = unit(normal)
    r = shrink(rough)[..., 0]
    r = np.sqrt(np.clip(r ** 2 + 0.5 * (1 - length), 0, 1))
    orm = np.stack([shrink(shadow)[..., 0], r, shrink(metal)[..., 0]], -1)
    save = lambda name, a: Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)).save(f"{work}/{atlas}_{name}.png")
    save("base", base)
    save("normal", normal * 0.5 + 0.5)
    save("orm", orm)
    print(atlas, names, f"{on.mean():.0%} used")


def export(work, data):
    """The meshes for the importer: corners that agree become one vertex; metres, parts from their own origins."""
    out = {}
    pins = {name: [0, side * S.ASIDE, S.PIN] for name, side in S.SIDE.items()}
    out["pins"] = {name: [v / 1000 for v in at] for name, at in pins.items()}
    for tag in ("near", "far"):
        for name, atlas in GROUPS:
            p, n, uv = (data[f"{name}_{tag}_{k}"] for k in ("p", "n", "uv"))
            corner = np.concatenate([(p - pins.get(name.removeprefix("knife_"), [0, 0, 0])) / 1000, n, np.clip(uv / np.array(B.SIZE[atlas]), 0, 1)], -1).reshape(-1, 8)
            key = np.round(corner * np.array([2e5] * 3 + [100] * 3 + [2e4] * 2)).astype(np.int64)
            _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
            v = corner[first]
            out[f"{name}_{tag}"] = dict(atlas=atlas, position=np.round(v[:, :3], 6).ravel().tolist(), normal=np.round(v[:, 3:6], 4).ravel().tolist(),
                                        uv=np.round(v[:, 6:], 6).ravel().tolist(), index=inverse.ravel().tolist())
    with open(f"{work}/blades.json", "w") as f:
        json.dump(out, f)


GROUPS = [("katana", "katana"), ("scabbard", "scabbard"), ("knife_blade", "knife"), ("knife_safe", "knife"), ("knife_bite", "knife")]

if __name__ == "__main__":
    work, wanted = sys.argv[1], sys.argv[2:] or list(PAINTS)
    data = np.load(f"{work}/mesh.npz")
    export(work, data)
    for atlas in wanted:
        finish(work, atlas, [{k: data[f"{name}_near_{k}"] for k in ("p", "n", "uv", "q", "paint", "mirrored")} for name, a in GROUPS if a == atlas])
