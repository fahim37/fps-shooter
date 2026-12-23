"""
Puts both weapons together at two levels of detail and lays them out on their textures. Every
corner also keeps the numbers its formula is written in (distance along the blade, way round the
handle...), so paint.py can work out the finished surface at any texel instead of the coarse mesh's.
Writes <work>/mesh.npz. Usage: python build.py <work>   (after solids.py)

The left half of nearly everything shares the right half's texels; it is marked `mirrored`.
"""
import sys
import numpy as np
import shapes as S

BODY, SHEATH, KNIFE = "katana", "scabbard", "knife"
SIZE = {BODY: (1024, 1024), SHEATH: (1024, 512), KNIFE: (1024, 512)}


class Mesh:
    """Triangle corners gathered by paint: position, normal, texel and three formula numbers each."""

    def __init__(self):
        self.p, self.n, self.uv, self.q, self.paint, self.mirrored = [], [], [], [], [], []

    def add(self, paint, p, n, uv, q=None, mirrored=False):
        p, n, uv = (np.asarray(a, float).reshape(-1, 3, k) for a, k in ((p, 3), (n, 3), (uv, 2)))
        q = np.zeros((len(p), 3, 3)) if q is None else np.asarray(q, float).reshape(-1, 3, 3)
        face = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
        keep = np.linalg.norm(face, axis=1) > 2e-4
        # Wind every triangle to face the way its normals do.
        flip = np.einsum("ij,ij->i", face, n.mean(1)) < 0
        for a in (p, n, uv, q):
            a[flip] = a[flip][:, [0, 2, 1]]
        self.p.append(p[keep]); self.n.append(n[keep]); self.uv.append(uv[keep]); self.q.append(q[keep])
        self.paint += [paint] * keep.sum()
        self.mirrored.append(np.full(keep.sum(), mirrored))

    def grid(self, paint, p, n, uv, q=None, mirrored=False):
        """Rows and columns of points, two triangles a cell, the diagonals turned about to stay even."""
        i, j = np.meshgrid(np.arange(p.shape[0] - 1), np.arange(p.shape[1] - 1), indexing="ij")
        i, j = i.ravel(), j.ravel()
        odd = ((i + j) % 2 == 1)[:, None]
        a, b, c, d = (i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j)
        pick = lambda arr: np.concatenate([np.stack([np.where(odd, arr[u], arr[v]) for u, v in ((a, a), (b, b), (c, d))], 1),
                                           np.stack([np.where(odd, arr[u], arr[v]) for u, v in ((a, b), (c, c), (d, d))], 1)])
        self.add(paint, pick(p), pick(n), pick(uv), None if q is None else pick(q), mirrored)

    def done(self):
        return dict(p=np.concatenate(self.p), n=np.concatenate(self.n), uv=np.concatenate(self.uv), q=np.concatenate(self.q),
                    paint=np.array(self.paint), mirrored=np.concatenate(self.mirrored))


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def flipped(p, mid):
    """The left half of a right half: turned over about its own middle line."""
    return np.stack([2 * mid - p[..., 0], p[..., 1], p[..., 2]], -1)


# ------------------------------------------------------------------ blades

def blade(mesh, kind, ts, across, strips):
    """The strips of facets on both flats. `across`: steps over each band; `strips`: (t0, t1, x, y, width, scale) on the texture."""
    lines = S.katana_lines if kind == "katana" else S.knife_lines
    for t0, t1, x, y, width, scale in strips:
        t = np.unique(np.concatenate([[t0], ts[(ts > t0) & (ts < t1)], [t1]]))
        for band, steps in enumerate(across):
            T, K = np.meshgrid(t, np.linspace(0, 1, steps + 1), indexing="ij")
            B = np.full(T.shape, band)
            p, h = S.strip_point(kind, T, B, K)
            e = 0.01
            n = np.cross(S.strip_point(kind, np.minimum(T + e, S.TIP if kind == "katana" else S.REACH), B, K)[0] - S.strip_point(kind, T - e, B, K)[0],
                         S.strip_point(kind, T, B, np.minimum(K + e, 1))[0] - S.strip_point(kind, T, B, np.maximum(K - e, 0))[0])
            # A band with no width here takes the direction of its neighbours along the blade.
            n = np.where(n[..., :1] < 0, -n, n)
            size = np.linalg.norm(n, axis=-1)
            for i in np.argwhere(size[:, 0] < 1e-9)[:, 0]:
                good = np.argwhere(size[:, 0] > 1e-7)[:, 0]
                if len(good):
                    n[i] = n[good[np.argmin(np.abs(good - i))]]
            n = unit(n)
            if band == 0 and kind == "knife":
                n = np.broadcast_to([0.0, 1, 0], p.shape).copy()
            # The spine's own band lies above the flat's on the texture.
            if kind == "katana":
                v = K * 3 if band == 0 else 3 + lines(T)[0][0] - h
            else:
                v = K * 1.5 if band == 0 else 1.8 + 9.8 - h
            uv = np.stack([x + (T - t0) / (t1 - t0) * width, y + v * scale], -1)
            q = np.stack([T, K, B], -1)
            mid = S.blade_side(T) if kind == "katana" else 0 * T
            mesh.grid("steel" if kind == "katana" else "edge", p, n, uv, q)
            mesh.grid("steel" if kind == "katana" else "edge", flipped(p, mid), n * [-1, 1, 1], uv, q, True)


# ------------------------------------------------------------------ turned parts

def loft(mesh, paint, groups, vs, rect, mids, square=S.SQUARE, halves=(1, -1), inward=False, span=None, flat_at=None):
    """
    Oval rings run along z, half the way round each. `groups` are runs of (z, half x, half y) with a
    smooth surface, a hard edge between runs. `rect` is the texture area: the way round lies across it
    and the profile down it; with a `span` (z0, z1) the part lies along the texture instead, placed by z.
    `flat_at` (x, y, scale) lays a closing face down as it is seen, about that texel.
    """
    x0, y0, x1, y1 = rect
    runs = [np.array(g, float) for g in groups]
    lengths = [np.concatenate([[0], np.cumsum(np.hypot(np.diff(g[:, 0]), np.diff((g[:, 1] + g[:, 2]) / 2)))]) for g in runs]
    total, start = sum(l[-1] for l in lengths), 0
    ox, oy = S.oval(vs, square)
    for g, l in zip(runs, lengths):
        cx, cy = mids(g[:, 0])
        cx, cy = np.broadcast_to(cx, g[:, 0].shape), np.broadcast_to(cy, g[:, 0].shape)
        p = np.stack([cx[:, None] + g[:, 1:2] * ox, cy[:, None] + g[:, 2:3] * oy, np.repeat(g[:, :1], len(vs), 1)], -1)
        along = np.gradient(p, axis=0) if len(g) > 2 else np.repeat((p[-1:] - p[:1]), len(g), 0)
        # Round the ring: the oval's own direction, sound even where a ring closes to a point.
        m = np.maximum(g[:, 1:3], 0.5)
        turn = np.stack([m[:, :1] * np.gradient(ox), m[:, 1:2] * np.gradient(oy), np.zeros((len(g), len(vs)))], -1)
        n = unit(np.cross(along, turn))
        # Along the seam at the edge and spine the two halves meet in one smooth surface.
        n[:, [0, -1], 0] = 0
        n = unit(n)
        out = np.stack([ox * np.ones((len(g), 1)), oy * np.ones((len(g), 1)), np.zeros((len(g), len(vs)))], -1)
        axis = np.sign(np.einsum("ijk,ijk->ij", n, out).sum() or 0)
        flat = abs(np.einsum("ijk,ijk->ij", n, out)).mean() < 0.2
        if flat:
            axis = 1.0
        n = n * (axis if not inward else -axis) if not flat else n
        a = (start + l) / total
        V, A = np.meshgrid(vs, a)
        fx, fy = ((1 - V) / 2, A) if span is None else ((np.repeat(g[:, :1], len(vs), 1) - span[0]) / (span[1] - span[0]), (1 - V) / 2)
        uv = np.stack([x0 + fx * (x1 - x0), y0 + fy * (y1 - y0)], -1)
        q = np.stack([V * S.HANDLE_ROUND / 2, start + np.repeat(l[:, None], len(vs), 1), np.repeat(g[:, :1], len(vs), 1)], -1)
        if flat_at is not None:
            fx, fy = g[:, 1:2] * ox, g[:, 2:3] * oy
            uv = np.stack([flat_at[0] + fx * flat_at[2], flat_at[1] - fy * flat_at[2]], -1)
            q = np.stack([fx, fy, 0 * fx], -1)
        for side in halves:
            ps, ns = (p, n) if side > 0 else (flipped(p, cx[:, None]), n * [-1, 1, 1])
            if flat:
                # A face square to the axis: it looks the way the profile says it should.
                facing = 1.0 if g[0, 1] > g[-1, 1] else -1.0
                facing *= -1 if inward else 1
                ns = np.broadcast_to([0.0, 0, facing if g.shape[1] == 3 else g[0, 3]], p.shape).copy()
                if g.shape[1] > 3:
                    ns[..., 2] = g[0, 3]
            mesh.grid(paint, ps, ns, uv, q, side < 0)
        start += l[-1]


def rounds(n):
    """Steps round half the oval, closer together where it turns sharply, so its outline never shows corners."""
    v = np.linspace(-1, 1, 2001)
    x, y = S.oval(v)
    x, y = x * 19, y * 21.5
    turn = np.abs(np.diff(np.unwrap(np.arctan2(np.gradient(y), np.gradient(x)))))
    run = np.concatenate([[0], np.cumsum(turn / turn.sum() + 0.9 / len(turn))])
    return np.interp(np.linspace(0, run[-1], n + 1), run, v)


def ball(mesh, paint, at, axes, half, rect, nu, nv, power):
    """A soft-cornered block: `axes` are its three directions, `half` its half sizes."""
    a, b = np.meshgrid(np.linspace(-np.pi, np.pi, nu + 1), np.linspace(-np.pi / 2, np.pi / 2, nv + 1), indexing="ij")
    f = lambda c: np.sign(c) * np.abs(c) ** (2 / power)
    g = lambda c: np.sign(c) * np.abs(c) ** (2 - 2 / power)
    ca, sa, cb, sb = np.cos(a), np.sin(a), np.cos(b), np.sin(b)
    local = np.stack([f(cb) * f(ca) * half[0], f(cb) * f(sa) * half[1], f(sb) * half[2]], -1)
    normal = unit(np.stack([g(cb) * g(ca) / half[0], g(cb) * g(sa) / half[1], g(sb) / half[2]], -1))
    axes = np.array(axes, float)
    x0, y0, x1, y1 = rect
    uv = np.stack([x0 + (a / np.pi + 1) / 2 * (x1 - x0), y0 + (b / np.pi + 0.5) * (y1 - y0)], -1)
    mesh.grid(paint, np.array(at) + local @ axes, normal @ axes, uv, np.stack([a, b, 0 * a], -1))


def solid(mesh, name, paints):
    """A part from solids.npz. `paints` is called with its triangles and says how each lies on the texture."""
    p, n = SOLIDS[f"{name}_p"], SOLIDS[f"{name}_n"]
    face = unit(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]))
    for mask, paint, uv, q, mirrored in paints(p, face):
        if mask.any():
            mesh.add(paint, p[mask].copy(), n[mask].copy(), uv[mask], q[mask], mirrored)


# ------------------------------------------------------------------ the katana

def katana(near):
    m = Mesh()
    point = np.linspace(S.TIP - S.KISSAKI, S.TIP, 11 if near else 6)
    ts = np.concatenate([np.linspace(28, S.TIP - S.KISSAKI, 27 if near else 12), point])
    strips = [(28, 250, 5, 0, 1014, 3.95), (250, S.TIP, 5, 150, 1014, 3.95)]
    blade(m, "katana", ts, [1, 1, 4, 1] if near else [1, 1, 1, 1], strips)

    # The collar (habaki): the blade's own section, a skin of gold over it.
    lines = S.katana_lines(np.zeros(1))
    section = [(18.0, 0), (17.2, 2.6), (15.6, 4.1), (lines[2][0][0] + 0.4, 5.0), (-3.0, 4.0), (-13.8, 1.95), (-17.4, 1.0), (-17.9, 0)]
    if not near:
        section = [section[i] for i in (0, 2, 3, 5, 7)]
    h, x = np.array(section).T
    run = np.concatenate([[0], np.cumsum(np.hypot(np.diff(h), np.diff(x)))])
    zs = [(0, 1.0), (31.8, 0.955), (33.2, 0.93), (S.HABAKI, 0.84)] if near else [(0, 1.0), (S.HABAKI, 0.93)]
    d, k = np.array(zs).T
    slant = np.where(d > 20, 1.0, 0)[:, None] * (h / 18 - 1) * 1.2
    dd = d[:, None] + slant
    p = np.stack([S.blade_side(dd) + x * k[:, None], S.blade_mid(dd) + h * (1 - (1 - k[:, None]) * 0.35), S.GUARD - dd], -1)
    tx, ty = np.gradient(x), np.gradient(h)
    n2 = unit(np.stack([-ty, tx], -1))
    n = np.broadcast_to(np.concatenate([n2, np.zeros((len(h), 1))], -1), p.shape).copy()
    n[n[..., 0] < 0] *= -1
    n[:, 0], n[:, -1] = [0, 1, 0], [0, -1, 0]
    if near:
        n[-1, :, 2] -= 1.2
        n[-2, :, 2] -= 0.5
        n = unit(n)
    uv = np.stack([450 + dd / 35 * 236, 606 + np.broadcast_to(run / run[-1], dd.shape) * 226], -1)
    q = np.stack([dd, np.broadcast_to(run, dd.shape), np.broadcast_to(h, dd.shape)], -1)
    m.grid("habaki", p, n, uv, q)
    m.grid("habaki", flipped(p, S.blade_side(dd)), n * [-1, 1, 1], uv, q, True)
    # Its front lip, closing the step down to the blade. It borrows the rim's texels, so it is not painted itself.
    lip = p[-1:].repeat(2, 0).copy()
    lip[1, :, 0] = S.blade_side(dd[-1]) + (lip[0, :, 0] - S.blade_side(dd[-1])) * 0.45
    lip[1, :, 1] = S.blade_mid(dd[-1]) + (lip[0, :, 1] - S.blade_mid(dd[-1])) * 0.9
    ln = np.broadcast_to([0.0, 0, -1], lip.shape).copy()
    m.grid("habaki", lip, ln, uv[-1:].repeat(2, 0), q[-1:].repeat(2, 0), True)
    m.grid("habaki", flipped(lip, S.blade_side(dd[-1])), ln, uv[-1:].repeat(2, 0), q[-1:].repeat(2, 0), True)

    # The guard: both faces share one square, its edges a strip.
    cx, cy = S.GUARD_MID

    def on_guard(p, face):
        a, b = p[..., 0] - cx, p[..., 1] - cy
        front, flat = face[:, 2] < 0, np.abs(face[:, 2]) > 0.3
        q = np.stack([a, b, p[..., 2]], -1)
        # The back face is seen most: it is the one painted, and the front reads it mirrored.
        disc = np.stack([220 + a * 4.9 * np.where(front, -1, 1)[:, None], 790 - b * 4.9], -1)
        turn = np.arctan2(b, a)
        turn = np.where((turn - turn[:, :1]) > np.pi, turn - 2 * np.pi, np.where((turn - turn[:, :1]) < -np.pi, turn + 2 * np.pi, turn))
        rim = np.stack([452 + ((turn + np.pi * 1.5) / (3 * np.pi)) * 566, 566 + (p[..., 2] - S.GUARD_FACE[0]) / 5.6 * 30], -1)
        yield flat & ~front, "guard", disc, q, False
        yield flat & front, "guard", disc, q * [-1, 1, 1], True
        yield ~flat, "rim", rim, q, False

    solid(m, f"guard_{'near' if near else 'far'}", on_guard)

    vs = rounds(12 if near else 7)
    at_guard = lambda z: (S.handle_mid(S.FUCHI[0])[0] + 0 * z, 1.6 + 0 * z)
    if near:
        # Washers (seppa) either side of the plate.
        loft(m, "seppa", [[(-59.4, 23.2, 25.7), (-58.0, 23.2, 25.7)], [(-58.0, 23.2, 25.7), (-58.0, 20.0, 23.0)]], vs, (800, 820, 1016, 850), at_guard)
        front = lambda z: (S.blade_side(0) + 0 * z, S.blade_mid(0) + 0 * z)
        loft(m, "seppa", [[(-66.0, 13.4, 23.6), (-65.0, 13.6, 23.8)], [(-66.0, 13.4, 23.6, -1.0), (-66.0, 3.0, 17.0, -1.0)]], vs, (800, 820, 1016, 850), front)
    collar = lambda z: S.handle_mid(z)
    f0, f1 = S.FUCHI
    if near:
        loft(m, "fuchi", [[(-58.1, 21.9, 24.2), (-57.2, 22.5, 24.8), (-55.0, 22.7, 25.0), (-48.5, 22.7, 25.0), (-46.0, 22.4, 24.7), (f1, 21.4, 23.7)],
                          [(f1, 21.4, 23.7, 1.0), (f1, 17.5, 19.5, 1.0)]], vs, (700, 606, 1020, 706), collar)
    else:
        loft(m, "fuchi", [[(f0, 22.6, 24.9), (f1, 22.6, 24.9)]], vs, (700, 606, 1020, 690), collar)

    # The wrapped handle. The mesh carries the wrap's swell and dips, the texture its silk.
    z = np.linspace(*S.WRAP, 41 if near else 6)
    v = np.array([-1, -0.72, -0.46, -0.22, 0, 0.22, 0.46, 0.72, 1.0]) if near else rounds(6)
    Z, V = np.meshgrid(z, v, indexing="ij")
    h = np.full(Z.shape, 1.3)
    if near:
        # Measured over the patch around each corner, so no corner lands on a stray thread.
        spread = [(0, 0), (1.6, 0), (-1.6, 0), (0, 0.05), (0, -0.05)]
        h = np.mean([S.wrap(np.clip(V + dv, -1, 1), Z + dz, False)[0] for dz, dv in spread], 0) + 0.12
    ox, oy = S.oval(V)
    n = np.stack([np.sign(ox) * np.abs(ox) ** (S.SQUARE - 1) / 20, np.sign(oy) * np.abs(oy) ** (S.SQUARE - 1) / 22, 0 * ox], -1)
    n = unit(n)
    uv = np.stack([(Z - S.WRAP[0]) / (S.WRAP[1] - S.WRAP[0]) * 1014 + 5, 302 + (1 - V) / 2 * 256], -1)
    q = np.stack([V, Z, h], -1)
    m.grid("wrap", S.handle_point(V, Z, h), n, uv, q)
    m.grid("wrap", S.handle_point(V, Z, h, -1), n * [-1, 1, 1], uv, q, True)

    # The pommel cap (kashira).
    k0, k1 = S.KASHIRA
    if near:
        side = [(k0, 15.0, 19.5), (k0, 18.2, 22.8)], [(k0, 18.2, 22.8), (k0 + 0.9, 18.7, 23.3), (k0 + 5, 18.7, 23.3), (k0 + 8.5, 17.9, 22.5), (k0 + 11, 15.9, 20.6), (k1 - 0.5, 12.8, 17.5), (k1, 8.5, 12.5)]
        side = [[(z, a, b, -1.0) for z, a, b in side[0]], side[1]]
        loft(m, "kashira", side, vs, (700, 712, 1020, 812), collar)
        loft(m, "cap", [[(k1, 8.5, 12.5, 1.0), (k1 + 0.01, 0.01, 0.01, 1.0)]], vs, (700, 830, 790, 1014), collar, flat_at=(704, 922, 7.2))
    else:
        loft(m, "kashira", [[(k0, 18.2, 22.8), (k1 - 3, 17.2, 21.8), (k1, 11, 16)], [(k1, 11, 16, 1.0), (k1 + 0.01, 0.01, 0.01, 1.0)]], vs, (700, 712, 1020, 812), collar)
    return m.done()


# ------------------------------------------------------------------ the scabbard (its mouth at the origin)

def scabbard(near):
    m = Mesh()
    vs = rounds(12 if near else 7)
    # Distances from the mouth run backward along -z.
    def run(groups):
        return [[(-d, *rest) for d, *rest in g] for g in groups]
    mids = lambda z: S.sheath_mid(-z)
    ix, iy = S.INNER
    if near:
        # Hollow: the lip, the wall going in, and a floor so deep that it is only darkness.
        loft(m, "lip", run([[(1.0, 17.6, 31.0), (0.0, 16.6, 30.0)], [(0.0, 16.6, 30.0, 1.0), (0.0, ix + 0.7, iy + 0.7, 1.0)]]),
             vs, (4, 402, 396, 440), mids, 2.2)
        loft(m, "inside", run([[(0.0, ix + 0.7, iy + 0.7), (0.25, ix + 0.2, iy + 0.2), (1.0, ix, iy), (20, ix - 0.2, iy - 0.2), (55, ix - 0.6, iy - 0.6)], [(55, ix - 0.6, iy - 0.6, 1.0), (55.01, 0.01, 0.01, 1.0)]]),
             vs, (4, 446, 396, 508), mids, 2.2, inward=True)
        zone = [[(1.0, 17.6, 31.0), (2.2, 18.1, 31.6), (6, 18.3, 31.8), (11.5, 18.1, 31.6), (13.0, 17.4, 30.6)], [(13.0, 17.4, 30.6), (13.2, 16.7, 28.9)],
                [(13.2, 16.7, 28.9), (45, 16.8, 29.0), (85, 16.8, 29.0), (125.5, 16.8, 29.0)],
                [(125.5, 16.8, 29.0), (126.0, 17.9, 30.2)], [(126.0, 17.9, 30.2), (127, 18.3, 30.7), (131, 18.3, 30.7), (132, 17.9, 30.2)], [(132, 17.9, 30.2), (132.5, 16.8, 28.9)],
                [(132.5, 16.8, 28.9), (S.CORD[0], 16.8, 28.9)],
                [(S.CORD[0], 16.8, 28.9), (S.CORD[0] + 0.8, 18.4, 30.5), (S.CORD[0] + 3, 18.9, 31.0), (157, 18.9, 31.0), (S.CORD[1] - 3, 18.9, 31.0), (S.CORD[1] - 0.8, 18.4, 30.5), (S.CORD[1], 16.8, 28.9)],
                [(S.CORD[1], 16.8, 28.8), (190, 16.8, 28.8)]]
        loft(m, "upper", run(zone), vs, (5, 2, 1019, 250), mids, 2.15, span=(0, -190))
        end = [[(190, 16.8, 28.8), (300, 16.5, 28.3), (410, 16.1, 27.6), (520, 15.6, 26.8), (630, 15.0, 25.9), (736, 14.4, 24.8)],
               [(736, 14.4, 24.8), (736.4, 15.4, 25.9)], [(736.4, 15.4, 25.9), (738, 15.8, 26.3), (752, 15.6, 26.0), (759, 14.6, 24.8), (764, 12.0, 21.0), (S.SHEATH, 7.0, 13.0)],
               [(S.SHEATH, 7.0, 13.0, -1.0), (S.SHEATH + 0.01, 0.01, 0.01, -1.0)]]
        loft(m, "lower", run(end), vs, (5, 256, 1019, 394), mids, 2.15, span=(-190, -S.SHEATH))
        # The knob the cord runs through and its two tails, on the side toward the player's eye.
        side = -1
        cx, cy = S.sheath_mid(157.0)
        ball(m, "kurigata", (cx + side * 21.5, cy + 2.0, -157.0), [(0, 0, -1), (0, 1, 0), (side, 0, 0)], (12.0, 6.5, 5.4), (404, 400, 560, 508), 14, 6, 3.0)
        ribbons(m, side)
    else:
        loft(m, "upper", run([[(0, 18.3, 31.8), (13, 18.3, 31.8), (13.4, 16.8, 29), (S.CORD[0], 16.8, 29), (S.CORD[0] + 1, 18.7, 30.8), (S.CORD[1] - 1, 18.7, 30.8), (S.CORD[1], 16.8, 28.8), (190, 16.8, 28.8)]]), vs, (5, 2, 1019, 250), mids, 2.15, span=(0, -190))
        loft(m, "lower", run([[(190, 16.8, 28.8), (450, 16.0, 27.4), (736, 14.4, 24.8)], [(736, 15.6, 26), (764, 11.0, 19.0)], [(764, 11, 19, -1.0), (764.01, 0.01, 0.01, -1.0)]]), vs, (5, 256, 1019, 394), mids, 2.15, span=(-190, -S.SHEATH))
        loft(m, "lip", run([[(0.0, 18.3, 31.8, 1.0), (0.01, 0.01, 0.01, 1.0)]]), vs, (4, 402, 396, 440), mids, 2.15)
    return m.done()


def ribbons(m, side):
    """The cord's ends: two flat braids lying along the lacquer, each ending in a gold tip."""
    for i, (v0, v1, v2, end) in enumerate([(-0.02, -0.30, -0.22, 268.0), (0.10, 0.12, 0.20, 246.0)]):
        d = np.array([168.0, 180, 192, 206, 222, 238, end - 6, end])
        k = (d - d[0]) / (d[-1] - d[0])
        v = v0 * (1 - k) ** 2 + 2 * v1 * k * (1 - k) + v2 * k ** 2
        half = np.array([4.0, 4.2, 4.4, 4.4, 4.4, 4.2, 3.6, 2.4])
        across = np.array([-1, -0.72, 0, 0.72, 1.0])
        lift = np.array([0.0, 1.5, 1.9, 1.5, 0.0])
        D, C = np.meshgrid(d, across, indexing="ij")
        V = v[:, None] + C * half[:, None] / 36.5
        cx, cy = S.sheath_mid(D)
        ox, oy = S.oval(V, 2.15)
        a, b = 16.8, 28.8
        n = unit(np.stack([side * ox ** 1.15 / a, np.sign(oy) * np.abs(oy) ** 1.15 / b, 0 * ox], -1))
        p = np.stack([cx + side * a * ox, cy + b * oy, -D], -1) + n * (lift + 0.15 + 1.8 * (D < 177))[..., None]
        ns = unit(n + np.stack([0 * C, 1.1 * C ** 3, 0 * C], -1))
        y = 402 + i * 52
        uv = np.stack([566 + (D - d[0]) / (end - d[0]) * 450, y + (C + 1) / 2 * 46], -1)
        m.grid("tail", p, ns, uv, np.stack([D - d[0], C * half[:, None], end - D], -1))


# ------------------------------------------------------------------ the butterfly knife

def on_handle(which):
    s = S.SIDE[which]

    def layout(p, face):
        u, w, x = p[..., 2], p[..., 1] * s, p[..., 0]
        ax = np.abs(face[:, 0])
        outer = face[:, 0] * x.mean(1) > 0
        q = np.stack([u, w, np.abs(x)], -1)
        flat = (ax > 0.4) & outer
        # Safe and bite, left and right walls all read one picture of a handle's side.
        chart = np.stack([4 + (u + 9) * 4.62, 164 + (20.6 - w) * 4.62], -1)
        yield flat, "side", chart, q, None
        # The back and the walls' two long edges are one strip, seen from the side and laid by where they are across it.
        out = face[:, 1] * s
        back = ~flat & (((out < -0.6) & (w.mean(1) < 3.2)) | ((out > 0.6) & (w.mean(1) > 14)))
        yield back, "back", np.stack([4 + (u + 9) * 4.62, 306 + (x + 5.7) * 4.0], -1), q, which == "safe"
        rest = ~flat & ~back
        # Cut walls and the channel: a plain strip, by how deep in they are.
        run = np.where(np.abs(face[:, 1:2]) > np.abs(face[:, 2:3]), u, w * 1.0)
        yield rest, "cut", np.stack([6 + (run + 24) * 4.0, 358 + np.clip(np.abs(x), 0, 6) * 4.5], -1), q, None

    return layout


def knife(near):
    parts = {}
    tag = "near" if near else "far"
    m = Mesh()
    belly = np.linspace(110, S.REACH, 17 if near else 6)
    ts = np.concatenate([[2, 4, 5.5, 7.5, 10, 13], np.linspace(22, 104, 9)]) if near else np.array([8.0, 62, 104])
    blade(m, "knife", np.concatenate([ts, belly]), [1, 1, 1, 3, 1] if near else [1, 1, 1, 1, 1], [(-0.35, S.REACH, 5, 2, 1014, 5.55)])

    def on_tang(p, face):
        u, y, x = p[..., 2], p[..., 1], p[..., 0]
        flat = np.abs(face[:, 0]) > 0.4
        q = np.stack([u, y, np.abs(x)], -1)
        yield flat & (face[:, 0] > 0), "tang", np.stack([6 + (u + 30) * 5.6, 392 + (10.4 - y) * 5.6], -1), q, False
        yield flat & (face[:, 0] < 0), "tang", np.stack([6 + (u + 30) * 5.6, 392 + (10.4 - y) * 5.6], -1), q, True
        yield ~flat, "tang", np.stack([6 + (u + 30) * 5.6, 392 + (10.4 - np.clip(y, -9.6, 10)) * 5.6], -1), q, True

    solid_at(m, f"tang_{tag}", on_tang)
    if near:
        for sx in (1, -1):
            for u in (-S.STOPS, S.STOPS):
                disc(m, "stop", (0, 0, S.PIN + u), sx, [(1.4, S.STOP), (5.0, S.STOP), (5.35, S.STOP - 0.4)], 14, (460, 440, 40))
    parts["blade"] = m.done()
    for which in ("safe", "bite"):
        h = Mesh()
        solid_at(h, f"{which}_{tag}", on_handle(which), paint_side=which == "bite")
        # Each handle carries its own pin: a cap over either wall, a washer inside it and the shaft
        # through the tang. The shaft is only ever glimpsed in the gap.
        at = (0, S.SIDE[which] * S.ASIDE, S.PIN)
        for sx in (1, -1):
            disc(h, "cap", at, sx, [(5.35, 5.4), (5.95, 5.3), (6.2, 4.8)], 16 if near else 8, (330, 440, 52), which == "safe")
            if near:
                disc(h, "stop", at, sx, [(1.6, 4.4), (2.2, 4.4)], 14, (460, 440, 40), True, False)
                disc(h, "stop", at, sx, [(0, S.AXLE), (1.6, S.AXLE)], 10, (460, 440, 40), True, False)
        if which == "bite" and near:
            latch(h)
        parts[which] = h.done()
    return parts


def solid_at(mesh, name, paints, paint_side=True):
    """A solid built round the pin, moved to where the pin is. Left and right halves share texels unless the layout says so."""
    p, n = SOLIDS[f"{name}_p"], SOLIDS[f"{name}_n"]
    face = unit(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]))
    for mask, paint, uv, q, mirrored in paints(p, face):
        for right in (True, False):
            half = mask & ((p[..., 0].mean(1) > 0) == right)
            if half.any():
                hidden = mirrored if mirrored is not None else (not right or not paint_side)
                mesh.add(paint, p[half] + [0, 0, S.PIN], n[half].copy(), uv[half], q[half], bool(hidden))


def disc(mesh, paint, at, sx, profile, n, where, hidden=False, closed=True):
    """A turned cap on a pin's axis: rings of (distance out, radius), closed by a flat face. `hidden` ones borrow another's texels."""
    a = np.arange(n + 1) / n * 2 * np.pi
    c, s = np.cos(a), np.sin(a)
    u0, v0, r0 = where
    ring = lambda x, r: np.stack([np.full(n + 1, at[0] + sx * x), at[1] + r * s, at[2] + r * c], -1)
    texel = lambda r: np.stack([u0 + r0 + c * r * r0 / profile[0][1] * 0.96, v0 + s * r * r0 / profile[0][1] * 0.96 + 0 * r], -1)
    q = lambda r: np.stack([c * r, s * r, np.full(n + 1, profile[0][1])], -1)
    out = np.stack([0 * a, s, c], -1)
    for i, ((x0, r_0), (x1, r_1)) in enumerate(zip(profile, profile[1:])):
        slope = unit(np.array([[(r_0 - r_1), (x1 - x0)]]))[0]
        lean = lambda k: unit(out * k + np.array([sx * (1 - k), 0, 0]))
        n0 = lean(1.0 if i == 0 else 0.6)
        n1 = lean(1.0 if i == 0 and len(profile) == 2 else 0.75 if i == 0 else 0.25)
        mesh.grid(paint, np.stack([ring(x0, r_0), ring(x1, r_1)]), np.stack([n0, n1]), np.stack([texel(r_0), texel(r_1)]), np.stack([q(r_0), q(r_1)]), hidden or sx < 0)
    if not closed:
        return
    x, r = profile[-1]
    rim, tx, qr = ring(x, r), texel(r), q(r)
    mid = np.array([at[0] + sx * (x + 0.05), at[1], at[2]])
    tri = lambda e, c0: np.stack([np.stack([e[i], e[i + 1], c0]) for i in range(n)])
    flat = np.broadcast_to([sx * 1.0, 0, 0], (n, 3, 3)).copy()
    mesh.add(paint, tri(rim, mid), flat, tri(tx, np.array([u0 + r0, v0])), tri(qr, np.array([0, 0, profile[0][1]])), hidden or sx < 0)


def latch(m):
    """The latch across the bite handle's end: a T that hooks the other handle when the knife is shut."""
    # Outline across the end: x across the handle, w out from the middle.
    pts = [(-4.6, 2.0), (4.6, 2.0), (4.6, 4.6), (2.6, 6.0), (2.6, 14.4), (-2.6, 14.4), (-2.6, 6.0), (-4.6, 4.6)]
    lo, hi, edge = 207.4, 210.4, 0.5
    # On the handle's side of the knife.
    pts = np.array(pts, float) * [1, S.SIDE["bite"]]
    mid = np.array([0, 7.0 * S.SIDE["bite"]])
    inner = pts - np.sign(pts - mid) * edge
    ring = lambda q, u: np.stack([q[:, 0], q[:, 1], np.full(len(q), S.PIN + u)], -1)
    tex = lambda q: np.stack([580 + (np.abs(q[:, 1]) - 2) * 5, 440 + q[:, 0] * 5], -1)
    zero = lambda a: np.zeros_like(a)
    loops = [(ring(pts, lo), pts), (ring(pts, hi - edge), pts), (ring(inner, hi), inner)]
    n = len(pts)
    for (a, ta), (b, tb) in zip(loops, loops[1:]):
        for i in range(n):
            j = (i + 1) % n
            quad = np.array([a[i], a[j], b[j], b[i]])
            f = unit(np.cross(quad[1] - quad[0], quad[2] - quad[0]))
            away = quad.mean(0) - np.array([*mid, S.PIN + (lo + hi) / 2])
            f = f if f @ away > 0 else -f
            t = np.array([tex(ta)[i], tex(ta)[j], tex(tb)[j], tex(tb)[i]])
            for tri in ((0, 1, 2), (0, 2, 3)):
                m.add("latch", quad[list(tri)][None], np.repeat(f[None], 3, 0)[None], t[list(tri)][None])
    top, tt = loops[-1][0], tex(inner)
    for tri in ((0, 1, 2), (0, 2, 7), (2, 3, 7), (3, 6, 7), (3, 4, 6), (4, 5, 6)):
        m.add("latch", top[list(tri)][None], np.broadcast_to([0.0, 0, 1], (1, 3, 3)).copy(), tt[list(tri)][None])


def check(groups):
    """What the animations rely on: the blades hide wholly inside their scabbard and handles. Prints the least room left (mm)."""
    p = groups["katana"]["p"].reshape(-1, 3)[np.repeat(np.isin(groups["katana"]["paint"], ["steel", "habaki"]), 3)]
    d = S.GUARD - p[:, 2]
    p, d = p[d > 1], d[d > 1]
    cx, cy = S.sheath_mid(d)
    wall = np.interp(d, [0, 126, 190, 736, 752, 764, S.SHEATH], [16.8, 16.8, 16.8, 14.4, 14.4, 12, 7]) - 1.2
    tall = np.interp(d, [0, 126, 190, 736, 752, 764, S.SHEATH], [29, 29, 28.8, 24.8, 24.8, 21, 13]) - 1.2
    fill = np.hypot((p[:, 0] - cx) / wall, (p[:, 1] - cy) / tall).max()
    p = groups["knife_blade"]["p"].reshape(-1, 3)[np.repeat(groups["knife_blade"]["paint"] == "edge", 3)]
    u = S.PIN - p[:, 2]
    # Folded, a handle has turned half way round its pin: what was `w` out is now 2 ASIDE - w.
    room = [S.WALL[0] - np.abs(p[:, 0]).max(), 2 * S.ASIDE - S.BACK[1] - np.abs(p[:, 1]).max(), 209.9 - u.max()]
    for which, side in S.SIDE.items():
        block_u, block_w = S.BLOCKS[which]
        room.append(2 * S.ASIDE - block_w - (p[u > block_u, 1] * side).max())
    print(f"the blade fills {fill:.0%} of its scabbard; room round the folded knife {min(room):.1f} mm")
    if fill > 1 or min(room) < 0.1:
        raise SystemExit("a blade no longer fits inside its cover")


if __name__ == "__main__":
    work = sys.argv[1]
    SOLIDS = np.load(f"{work}/solids.npz")
    out = {}
    for near in (True, False):
        tag = "near" if near else "far"
        groups = {"katana": katana(near), "scabbard": scabbard(near), **{f"knife_{k}": v for k, v in knife(near).items()}}
        for name, part in groups.items():
            for key, value in part.items():
                out[f"{name}_{tag}_{key}"] = value
        if near:
            check(groups)
        count = {k: len(v["p"]) for k, v in groups.items()}
        print(tag, count, "katana", count["katana"] + count["scabbard"], "knife", sum(v for k, v in count.items() if k.startswith("knife")))
    np.savez(f"{work}/mesh.npz", **out)
