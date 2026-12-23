"""
The first-person glove as a solid: signed distances (mm) to a hand built round the soldier's own
bind-pose joints (joints.ts), in the right hand bone's frame: +Y along the fingers, +Z toward the
thumb, the back of the hand toward +X. sculpt.py meshes it, bake.py paints it.

First person draws the hand at 0.89 of the skeleton's size, so sizes here are life size / 0.89.
"""
import json
import numpy as np

FINGERS = ["index", "middle", "ring", "pinky"]
CHAINS = FINGERS + ["thumb"]
# Radii at the knuckle, the two joints and the tip.
RADII = {
    "index": (12.3, 11.2, 10.2, 8.9), "middle": (12.5, 11.4, 10.4, 9.1), "ring": (12.0, 10.9, 9.9, 8.7),
    "pinky": (10.9, 9.8, 8.9, 7.8), "thumb": (15.0, 13.0, 12.2, 9.8),
}
# Where each finger's palm bone starts at the wrist, and how thick the hand is there.
WRISTS = {"index": ((-6, 8, 15), 15.5), "middle": ((-5, 4, 5), 16.5), "ring": ((-6, 4, -7), 16.0), "pinky": ((-8, 8, -17), 14.5)}


def rotate(q, v):
    x, y, z, w = q
    u = np.array([x, y, z])
    v = np.array(v, float)
    return v + 2 * np.cross(u, np.cross(u, v) + w * v)


class Joints:
    def __init__(self, path):
        data = json.load(open(path))["r"]
        self.at = {n: np.array(j["at"]) for n, j in data.items()}
        self.turn = {n: j["turn"] for n, j in data.items()}
        self.chain = {f: [self.at[f"{f}_01"], self.at[f"{f}_02"], self.at[f"{f}_03"], self.at[f"{f}_04_leaf"]] for f in CHAINS}
        # The way each chain's joints bend (+Z of the joint) is its palm side; its back is the other.
        self.back = {f: -rotate(self.turn[f"{f}_02"], (0, 0, 1)) for f in CHAINS}


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def length(v):
    return np.sqrt(np.einsum("...i,...i->...", v, v))


def round_cone(p, a, b, ra, rb):
    """Capsule from a to b whose radius goes from ra to rb."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    ba = b - a
    l2 = ba @ ba
    rr = ra - rb
    a2 = l2 - rr * rr
    il2 = 1 / l2
    pa = p - a
    y = pa @ ba
    z = y - l2
    x = pa * l2 - y[..., None] * ba
    x2 = np.einsum("...i,...i->...", x, x)
    y2, z2 = y * y * l2, z * z * l2
    k = np.sign(rr) * rr * rr * x2
    d = (np.sqrt(x2 * a2 * il2) + y * rr) * il2 - ra
    d = np.where(np.sign(z) * a2 * z2 > k, np.sqrt(x2 + z2) * il2 - rb, d)
    return np.where(np.sign(y) * a2 * y2 < k, np.sqrt(x2 + y2) * il2 - ra, d)


def ellipsoid(p, c, r, axes=None):
    q = p - np.asarray(c, float)
    if axes is not None:
        q = q @ np.asarray(axes, float).T
    r = np.asarray(r, float)
    k0 = length(q / r)
    k1 = length(q / (r * r))
    return k0 * (k0 - 1) / np.maximum(k1, 1e-6)


def frame(y, x):
    """Rows x, y, z of a right-handed frame with this y and roughly this x."""
    y = np.array(y, float); y /= np.linalg.norm(y)
    x = np.array(x, float); x -= y * (x @ y); x /= np.linalg.norm(x)
    return np.stack([x, y, np.cross(x, y)])


def along(p, chain):
    """Per point: how far along a chain of joints (mm from the first; negative before it) and the nearest point on it."""
    best = np.full(p.shape[:-1], np.inf)
    t_out = np.zeros(p.shape[:-1])
    at = np.zeros(p.shape)
    done = 0.0
    for i in range(3):
        a, b = chain[i], chain[i + 1]
        d = b - a
        n = np.linalg.norm(d)
        t = (p - a) @ d / n
        t = np.clip(t, -1e9 if i == 0 else 0, 1e9 if i == 2 else n)
        c = a + t[..., None] * d / n
        dist = length(p - c)
        nearer = dist < best
        best = np.where(nearer, dist, best)
        t_out = np.where(nearer, done + t, t_out)
        at = np.where(nearer[..., None], c, at)
        done += n
    return t_out, at, best


def finger(p, j, name):
    a, b, c, d = j.chain[name]
    r = RADII[name]
    back = j.back[name]
    end = d - (d - c) / np.linalg.norm(d - c) * 3.0
    s = smin(round_cone(p, a, b, r[0], r[1]), round_cone(p, b, c, r[1], r[2]), 3)
    s = smin(s, round_cone(p, c, end, r[2], r[3]), 3)
    # Joints stand a little proud on the back; the pads between them swell on the palm side.
    for at, rad in ((b, r[1]), (c, r[2])):
        s = smin(s, ellipsoid(p, at + back * 1.2, (rad * 0.93, rad * 1.15, rad * 0.93), frame(d - a, back)), 6)
    for p0, p1, r0, r1, out in ((a, b, r[0], r[1], 1.7), (b, c, r[1], r[2], 1.5), (c, end, r[2], r[3], 1.5)):
        axes = frame(p1 - p0, back)
        rad = (r0 + r1) / 2
        s = smin(s, ellipsoid(p, (p0 + p1) / 2 - back * out, (rad * 0.93, np.linalg.norm(p1 - p0) * 0.55, rad * 0.93), axes), 7)
    # The back of the fingertip is flattened, over the nail.
    nail = (p - (end + back * r[3] * 0.84)) @ back
    near_tip = np.clip(((p - c) @ (d - c) / np.linalg.norm(d - c)) / np.linalg.norm(d - c), 0, 1)
    return smax(s, nail - 6 * (1 - near_tip), 4)


def palm(p, j):
    s = None
    for f in FINGERS:
        w, rw = WRISTS[f]
        a = j.chain[f][0]
        cone = round_cone(p, np.array(w, float), a + np.array([0.5, 1.0, 0]), rw, RADII[f][0] + 1.4)
        s = cone if s is None else smin(s, cone, 12)
    # The heel of the thumb, the outside heel, and the pad under the knuckles.
    t1, t2 = j.chain["thumb"][0], j.chain["thumb"][1]
    s = smin(s, ellipsoid(p, (-21, 40, 26), (15, 33, 17), frame(t2 - t1 + np.array([6, 22, -6]), (1, 0, 0))), 12)
    s = smin(s, ellipsoid(p, (-17, 38, -31), (14, 34, 14)), 12)
    s = smin(s, ellipsoid(p, (-14, 90, -5), (12, 13, 44)), 9)
    # Hollow of the palm.
    s = smax(s, -ellipsoid(p, (-41, 58, -4), (14, 26, 20)), 16)
    return s


def wrist(p):
    """Glove cuff down the wrist; it narrows from the hand and is an oval wider than it is thick."""
    y = p[..., 1]
    # Below the wrist the forearm carries the glove at full size, so it is drawn no larger than life.
    rz = np.interp(y, [-64, -40, -14, 4, 22], [31.0, 30.0, 30.5, 32.0, 32.0])
    rx = np.interp(y, [-64, -40, -14, 4, 22], [25.0, 24.0, 23.0, 21.0, 15.0])
    q = np.sqrt((p[..., 0] + 6) ** 2 / rx ** 2 + p[..., 2] ** 2 / rz ** 2)
    radial = (q - 1) * np.minimum(rx, rz)
    return smax(radial, np.abs(y + 22) - 40, 4)


def base(p, j):
    """The bare glove: palm, fingers and cuff, without what is sewn on."""
    s = smin(palm(p, j), wrist(p), 16)
    thumb = finger(p, j, "thumb")
    # The web between thumb and index is a thin sheet, not a lump.
    t2, a = j.chain["thumb"][1], j.chain["index"][0]
    web = round_cone(p, t2 + (a - t2) * 0.18 + np.array([4, -10, -6]), a + np.array([-3, -14, 0]), 9.5, 9.0)
    s = smin(s, web, 12)
    s = smin(s, thumb, 11)
    fingers = None
    for f in FINGERS:
        d = finger(p, j, f)
        fingers = d if fingers is None else np.minimum(fingers, d)
    return smin(s, fingers, 6)


def knuckle_line(j, z):
    zs = np.array([j.chain[f][0][2] for f in FINGERS][::-1])
    ys = np.array([j.chain[f][0][1] for f in FINGERS][::-1])
    return np.interp(z, zs, ys)


def guard(p, j, b):
    """Moulded knuckle guard: a plate over the back of the hand with a raised shell over each knuckle."""
    y0 = knuckle_line(j, p[..., 2])
    dy, dz = p[..., 1] - (y0 - 12), p[..., 2] + 5
    edge = np.maximum(np.abs(dy) - 17, np.abs(dz) - 44)
    corner = length(np.maximum(np.stack([np.abs(dy) - 9, np.abs(dz) - 36], -1), 0)) - 8
    outline = np.where((np.abs(dy) > 9) & (np.abs(dz) > 36), corner, edge)
    plate = smax(smax(b - 1.6, outline, 1.5), -(p[..., 0] - 1), 1.5)
    shells = None
    for f in FINGERS:
        a = j.chain[f][0]
        r = RADII[f][0]
        d = ellipsoid(p, a + np.array([r - 2.0, -5.0, 0]), (6.2, 13.5, r * 0.80), frame((-0.12, 1, 0), (1, 0, 0)))
        shells = d if shells is None else np.minimum(shells, d)
    return smin(plate, shells, 2)


def strap(p, b):
    """Wrist strap with its pull tab on the back, and the hem of the cuff."""
    y = p[..., 1]
    band = smax(b - 1.7, np.abs(y + 17) - 10.5, 1.2)
    tab = smax(smax(b - 3.0, np.abs(y + 17) - 8, 1.2), np.maximum(np.abs(p[..., 2] + 2) - 17, 6 - p[..., 0]), 1.2)
    hem = smax(b - 1.1, np.abs(y + 41) - 3.5, 1)
    return np.minimum(np.minimum(band, tab), hem)


def glove(p, j):
    b = base(p, j)
    return smin(np.minimum(b, strap(p, b)), guard(p, j, b), 0.8)


def gradient(field, p, h=0.4):
    out = np.empty(p.shape)
    for k in range(3):
        d = np.zeros(3); d[k] = h
        out[..., k] = field(p + d) - field(p - d)
    return out / np.maximum(length(out), 1e-9)[..., None]
