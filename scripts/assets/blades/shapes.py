"""
The two blades as formulas, in weapon space but in millimetres: the hold at the origin, the blade
toward -Z, the cutting edge toward -Y, the flats facing +-X. The outlines, the wrap and the grinds
live here once, so the mesh (build.py, solids.py) and the textures (paint.py) agree to the hair.
"""
import numpy as np


def smooth(a, b, x):
    k = np.clip((x - a) / (b - a), 0, 1)
    return k * k * (3 - 2 * k)


def mix(a, b, k):
    return a + (b - a) * k


# ------------------------------------------------------------------ katana

GUARD = -65.0          # the scabbard's mouth when seated (weapons-meta.json: katana.guard)
TIP = 751.3            # guard to tip, along z
POMMEL = 233.7
TOP_AT_TIP = 35.2      # the tip's height, as the animations know it
HABAKI = 34.0          # the collar's length: at rest the sword stands about this far out of its scabbard
KISSAKI = 38.0         # the point's length, from the yokote line

# The blade's middle is an arc of about 4.7 m radius that leaves the guard dipping slightly and
# rises to the tip, carrying on the rise of the handle behind it.
_BEND = 1.064e-4
_WIDTH_TIP = 24.5
_SLOPE = (2.0 + _BEND * TIP ** 2 - (TOP_AT_TIP - _WIDTH_TIP / 2)) / TIP


def blade_mid(t):
    """Height of the blade's middle `t` mm ahead of the guard. The scabbard follows the same line."""
    return 2.0 - _SLOPE * t + _BEND * t ** 2


def blade_side(t):
    """The old sword leaned 7 mm to the left by its tip; the animations aim that tip."""
    return -1.2 - 0.008 * t


def blade_width(t):
    return mix(33.0, _WIDTH_TIP, np.clip(t / TIP, 0, 1) ** 1.15)


def katana_lines(t):
    """The blade's long lines at `t`: height over the middle and half thickness, from spine to edge."""
    t = np.asarray(t, float)
    w = blade_width(t)
    k = np.clip((t - (TIP - KISSAKI)) / KISSAKI, 0, 1)
    top = w / 2
    # The point: the edge sweeps up to meet the spine, and every facet thins out to nothing there.
    edge = top - w * (1 - k ** 2.15) ** 0.92
    fade = (1 - k) ** 0.8
    thick = mix(3.45, 2.35, t / TIP) * fade
    spine = mix(2.6, 1.75, t / TIP) * fade
    ridge = top - 0.33 * w * (1 - k ** 1.7)
    low = np.minimum(edge + 1.3 * (1 - k), ridge)
    return [
        (top, np.zeros_like(w)),
        (np.maximum(top - 1.5 * fade, edge), spine),
        (ridge, thick),
        (low, 0.36 * fade),
        (edge, np.zeros_like(w)),
    ]


GROOVE = (52.0, 640.0)  # the bo-hi: a groove down each flat above the ridge, from here to here


def katana_hollow(t, r, band):
    """How far the surface stands proud of the straight facets (mm): the full belly, less the groove."""
    lines = katana_lines(t)
    # The wide facet is slightly full, as a polisher leaves it: its shine rolls instead of flashing.
    hi, lo = lines[2][0], lines[3][0]
    k = np.clip((hi - r) / np.maximum(hi - lo, 1e-3), 0, 1)
    out = np.where(band == 2, 0.62 * np.sin(np.pi * k ** 0.9) * smooth(TIP, TIP - KISSAKI, t), 0)
    top, ridge = lines[1][0], lines[2][0]
    mid, half = (top + ridge) / 2, np.maximum((top - ridge) * 0.36, 1e-3)
    d = np.abs(r - mid) / half
    ends = np.minimum(t - GROOVE[0], GROOVE[1] - t) / half
    d = np.where(ends < 1, np.sqrt(d ** 2 + np.maximum(0, 1 - ends) ** 2), d)
    # Its lips are rolled over softly: a sharp one is thinner than a pixel and glitters in dashes.
    return np.where(band == 1, -0.62 * np.clip(1 - d ** 2, 0, 1) ** 1.6, out)


def temper(t):
    """The hamon: how far up from the edge the hardened steel reaches (mm). Slow rolls with small clove heads."""
    roll = 1.7 * np.sin(t / 21.0 + 0.7) + 1.15 * np.sin(t / 9.7 + 1.9 * np.sin(t / 53.0)) + 0.55 * np.sin(t / 4.1 + 2.0 * np.sin(t / 17.0))
    heads = 1.5 * np.maximum(0, np.sin(t / 13.3 + 0.8 * np.sin(t / 37.0))) ** 3
    body = 7.6 * blade_width(t) / 33 + roll + heads
    # In the point it runs round after the edge and turns back along the spine.
    return np.where(t > TIP - KISSAKI, mix(body, 6.0, smooth(TIP - KISSAKI - 6, TIP - KISSAKI + 10, t)), body)


# The handle: a rounded, slightly squared oval that narrows toward the pommel, fitted within a
# millimetre to the one the hand poses were first solved on.
FUCHI = (-59.4, -45.0)
WRAP = (-45.0, 221.0)
KASHIRA = (221.0, POMMEL)
SQUARE = 2.45
SAME_DEPTH = 1.55      # the ray skin lies this far inside that oval; the silk rises to it, its crossings a little past


def handle_mid(z):
    return -0.4 - 0.0225 * z, 2.0 + 1.8e-4 * (np.asarray(z, float) + 35) ** 2


def handle_half(z):
    k = smooth(60, 235, z)
    return mix(20.6, 16.9, k), mix(23.2, 22.7, k)


_a = np.linspace(-np.pi / 2, np.pi / 2, 4001)
_ox = 19.0 * np.abs(np.cos(_a)) ** (2 / SQUARE)
_oy = 21.5 * np.sign(np.sin(_a)) * np.abs(np.sin(_a)) ** (2 / SQUARE)
_run = np.concatenate([[0], np.cumsum(np.hypot(np.diff(_ox), np.diff(_oy)))])
HANDLE_ROUND = _run[-1]  # half the way round (mm)


def oval(v, square=SQUARE):
    """Unit oval at `v` (-1 at the edge side, +1 at the spine side, evenly spaced on the right flat)."""
    a = np.interp(v, _run / _run[-1] * 2 - 1, _a)
    c, s = np.cos(a), np.sin(a)
    return np.abs(c) ** (2 / square), np.sign(s) * np.abs(s) ** (2 / square)


DIAMOND = (WRAP[1] - WRAP[0]) / 10
BAND = 0.55 * DIAMOND  # width of the silk along the handle


def _sweep(v):
    """How the silk crosses the flat: steep through the middle, square to the handle round the edges."""
    return np.tanh(3.3 * v) / np.tanh(3.3)


def wrap(v, z, detail=True):
    """
    The wrapped surface at (v, z): height over the ray skin (mm), what lies on top (0 ray skin,
    1 silk, 2 the gold ornament), how far across the silk band (-1..1) and along it (mm).
    Two bands cross on the middle of each flat, taking turns on top, and lie side by side round the edges.
    """
    q = (z - WRAP[0]) / DIAMOND
    g = _sweep(v) / 4
    half = BAND / DIAMOND / 2 * (1 - 0.2 * np.exp(-(v / 0.22) ** 2))
    qa, qb = q - g, q + g
    na, nb = np.round(qa), np.round(qb)
    ta, tb = (qa - na) / half, (qb - nb) / half
    rise = 1.35
    dome = lambda t: rise * np.clip(1 - np.abs(t) ** 4.5, 0, None) ** 0.5
    ha, hb = dome(ta), dome(tb)
    # Where they cross, the one on top is lifted over the other.
    cross = np.exp(-(v / 0.33) ** 4)
    turn = np.round(q).astype(int) % 2 == 0
    lift = rise * 0.95 * cross
    a = np.where(ha > 0, ha + np.where(turn, lift * smooth(1.35, 0.9, np.abs(tb)), 0), 0)
    b = np.where(hb > 0, hb + np.where(~turn, lift * smooth(1.35, 0.9, np.abs(ta)), 0), 0)
    on_a = a >= b
    silk = np.maximum(a, b)
    across = np.where(on_a, ta, tb)
    along = v * HANDLE_ROUND / 2 * np.where(on_a, 1, -1) + np.where(on_a, na, nb) * 7.3
    # The menuki: a small gold wave under the silk, seen in two of the windows on each flat.
    at = WRAP[0] + 4 * DIAMOND
    m = 1 - ((z - at) / 21) ** 2 - (v * HANDLE_ROUND / 2 / 7.5) ** 2
    gold = 1.9 * np.clip(m, 0, 1) ** 0.4
    ridges = 0.35 * np.sin((z - at) * 0.9 + 1.2 * np.sin(v * HANDLE_ROUND / 2 * 0.55) + v * 9) * np.clip(m * 3, 0, 1)
    gold = np.where(m > 0, gold + (ridges if detail else 0), 0)
    under = gold
    height = np.maximum(silk, 0)
    kind = np.where(silk > 0.02, 1, np.where(gold > 0.05, 2, 0))
    height = np.where(kind == 1, np.maximum(silk, np.minimum(gold + 0.45, silk + 0.8) * (gold > 0)), under)
    if detail:
        cords = 0.09 * np.abs(np.sin(across * np.pi * 4)) ** 0.6
        weave = 0.045 * np.sin(along * 2 * np.pi / 1.15 + np.floor((across + 1) * 4) * np.pi)
        height = height + np.where(kind == 1, (cords + weave) * np.clip((1 - np.abs(across)) * 5, 0, 1), 0)
    return height, kind, across, along


def handle_point(v, z, h, side=1):
    """A point on the handle, `h` mm over the ray skin."""
    cx, cy = handle_mid(z)
    a, b = handle_half(z)
    ox, oy = oval(v)
    a, b = a - SAME_DEPTH + h, b - SAME_DEPTH + h
    return np.stack([cx + side * a * ox, cy + b * oy, np.broadcast_to(z, np.shape(cx + a * ox)).astype(float)], -1)


# The scabbard, from its mouth: distance from the mouth, half width in x and y, and what it is.
SHEATH = 767.0
INNER = (7.6, 20.6)    # the opening the collar slides into
CORD = (137.0, 177.0)  # where the cord is wound on, past the hand that holds the scabbard


def sheath_mid(d):
    return blade_side(d) + 1.2 - 0.9, blade_mid(d) - 1.6 * smooth(120, 0, d)


# ------------------------------------------------------------------ butterfly knife

PIN = -69.9            # the two pins lie side by side at this z...
ASIDE = 10.4           # ...this far above (safe) and below (bite) the middle: each on its handle's own centreline
SIDE = {"safe": 1, "bite": -1}
KNIFE_TIP = -279.5
HEEL = -99.0           # where the tang ends and the grinds may begin
KNIFE_THICK = 1.5      # half the blade's thickness
REACH = HEEL - KNIFE_TIP
CLIP = 104.0           # where the spine starts to drop toward the point


def knife_spine(t):
    k = np.clip((t - CLIP) / (REACH - CLIP), 0, 1)
    return 9.8 - 5.2 * k - 1.7 * np.sin(np.pi * k) ** 1.2


def knife_edge(t):
    belly = -9.3 - 6.6 * smooth(-10, 122, t)
    k = np.clip((t - 116) / (REACH - 116), 0, 1)
    return mix(belly, 4.6, k ** 2.15)


def knife_lines(t):
    """From the middle of the spine to the edge: height and half thickness."""
    t = np.asarray(t, float)
    spine, edge = knife_spine(t), knife_edge(t)
    k = np.clip((t - 118) / (REACH - 118), 0, 1)
    thick = KNIFE_THICK * (1 - k ** 2.2) ** 0.8
    # The false edge along the clip, and the plunge where the main grind starts.
    s = smooth(58, 78, t)
    swedge = spine - 4.6 * s * (1 - k ** 2)
    top = mix(thick, np.minimum(0.32, thick), s)
    plunge = smooth(4, 13, t) ** 0.7
    grind = mix(edge, mix(1.2, 4.6, k ** 1.6), plunge)
    grind = np.minimum(grind, swedge)
    low = np.minimum(edge + 1.25 * (1 - k * 0.6) * plunge * (1 - k ** 6), grind)
    return [
        (spine, np.zeros_like(t)),
        (spine, top),
        (swedge, thick),
        (grind, thick),
        (low, mix(thick, np.minimum(0.3, thick), plunge)),
        (edge, mix(thick, 0, plunge)),
    ]


FULLER = (15.0, 64.0)


def knife_hollow(t, y, band):
    """The fuller in the upper flat, and the main grind hollowed by the wheel."""
    lines = knife_lines(t)
    d = np.abs(y - 5.7) / 1.95
    ends = np.minimum(t - FULLER[0], FULLER[1] - t) / 1.75
    d = np.where(ends < 1, np.sqrt(d ** 2 + np.maximum(0, 1 - ends) ** 2), d)
    groove = -0.55 * np.clip(1 - d ** 2, 0, 1) ** 1.2
    hi, lo = lines[3][0], lines[4][0]
    k = np.clip((hi - y) / np.maximum(hi - lo, 1e-3), 0, 1)
    hollow = -0.2 * np.sin(np.pi * k) * np.clip((hi - lo) / 12, 0, 1)
    return np.where(band == 2, groove, np.where(band == 3, hollow, 0))


def strip_point(kind, t, band, k):
    """A point of a blade: band of facets `band`, `k` of the way across it."""
    lines, hollow = (katana_lines, katana_hollow) if kind == "katana" else (knife_lines, knife_hollow)
    L = lines(t)
    y = np.choose(band, [mix(L[i][0], L[i + 1][0], k) for i in range(len(L) - 1)])
    x = np.choose(band, [mix(L[i][1], L[i + 1][1], k) for i in range(len(L) - 1)])
    x = np.maximum(x + hollow(t, y, band), 0)
    if kind == "katana":
        # Square to the arc, not to the guard.
        slope = -_SLOPE + 2 * _BEND * t
        n = 1 / np.sqrt(1 + slope ** 2)
        lean = smooth(0, 60, t) * smooth(TIP, TIP - 60, t)
        return np.stack([blade_side(t) + x, blade_mid(t) + y, GUARD - t + y * slope * n * lean], -1), y
    return np.stack([x, y, HEEL - t], -1), y


# The handles, open: u runs back from the pins, w out from the knife's middle. A handle turns half
# way round its own pin, out and over, and so stays on its own side of the knife. That also turns it
# over: what faces the other handle when open faces away when shut. So the channel the blade folds
# into is open along the outer edge, and the back joining the two walls lies along the inner one.
WALL = (2.1, 5.7)      # inside and outside of a wall (x)
# No corner ahead of the pin may be further from it than ASIDE, or it would sweep into the other handle.
HANDLE_OUTLINE = [(-7.6, 6.9), (-7.6, 13.9), (-3.4, 18.5), (6.0, 19.1), (11.0, 20.2), (17.0, 20.2), (22.0, 19.1), (205.4, 19.1),
                  (209.9, 15.2), (209.9, 4.0), (207.6, 1.7), (-2.6, 1.7)]
HANDLE_ROUND_OFF = [2.4, 2.4, 2.4, 5, 4, 4, 3, 2.2, 2.2, 1.2, 1.2, 2.4]
BACK = (18.5, 3.7)     # the back starts this far behind the pin, clear of the tang's tail, and is this deep (w)
BLOCKS = {"safe": (199.5, 11.2), "bite": (199.5, 17.8)}  # the channel's end, filled as far as the folded point leaves room
SLOT_MID, SLOT_HALF, SLOT_LEAN = 10.4, 4.1, 3.4
SLOTS = [(27.0, 55.0), (61.0, 86.0), (92.0, 114.0), (120.0, 138.5), (144.5, 159.5)]
HOLE = (171.5, 10.4, 3.7)
# The zen pins stand in the tang on the knife's middle, this far behind and ahead of the pins. Open,
# the inner edge of each handle seats on the rear one; shut, its outer edge seats on the front one.
STOPS, STOP, SEAT = 12.2, 2.2, 2.35
SCREWS = [(17.5, 10.4), (189.0, 10.4)]
AXLE, BORE, BOSS = 2.4, 2.75, 5.4  # a handle's pin, its hole in the tang and the tang round it (radius)


def rounded(points, radii, steps=3):
    """A polygon with its corners rounded off."""
    out = []
    n = len(points)
    for i, p in enumerate(points):
        p = np.array(p, float)
        a, b = np.array(points[i - 1], float) - p, np.array(points[(i + 1) % n], float) - p
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        a, b = a / la, b / lb
        r = radii[i] if np.ndim(radii) else radii
        half = np.arccos(np.clip(a @ b, -1, 1)) / 2
        cut = min(r / np.tan(half), la * 0.49, lb * 0.49) if r > 0 else 0
        if cut < 1e-3:
            out.append(p)
            continue
        r = cut * np.tan(half)
        c = p + (a + b) / np.linalg.norm(a + b) * r / np.sin(half)
        s, e = p + a * cut - c, p + b * cut - c
        t0 = np.arctan2(s[1], s[0])
        dt = (np.arctan2(e[1], e[0]) - t0 + np.pi) % (2 * np.pi) - np.pi
        out += [c + r * np.array([np.cos(t0 + dt * j / steps), np.sin(t0 + dt * j / steps)]) for j in range(steps + 1)]
    return np.array(out)


def circle(cx, cy, r, n, turn=0.0):
    a = np.arange(n) / n * 2 * np.pi + turn
    return np.stack([cx + r * np.cos(a), cy + r * np.sin(a)], -1)


def slot_outline(a, b, steps=3):
    s = SLOT_LEAN
    pts = [(a, SLOT_MID - SLOT_HALF), (b - s, SLOT_MID - SLOT_HALF), (b, SLOT_MID + SLOT_HALF), (a + s, SLOT_MID + SLOT_HALF)]
    return rounded(pts, 1.7, steps)


def polygon_distance(p, poly):
    """Signed distance from points (n, 2) to a closed polygon, below 0 inside it."""
    poly = np.asarray(poly, float)
    best = np.full(len(p), 1e9)
    inside = np.zeros(len(p), bool)
    for a, b in zip(poly, np.roll(poly, -1, 0)):
        ab, ap = b - a, p - a
        k = np.clip(ap @ ab / max(ab @ ab, 1e-12), 0, 1)
        best = np.minimum(best, np.hypot(*(ap - k[:, None] * ab).T))
        cross = (a[1] > p[:, 1]) != (b[1] > p[:, 1])
        with np.errstate(divide="ignore", invalid="ignore"):
            inside ^= cross & (p[:, 0] < (b[0] - a[0]) * (p[:, 1] - a[1]) / (b[1] - a[1]) + a[0])
    return np.where(inside, -best, best)


# ------------------------------------------------------------------ the guard

GUARD_FACE = (-65.0, -59.4)
GUARD_MID = (0.2, 1.2)
SEPPA = (14.2, 24.0)


def guard_radius(a):
    """Four broad lobes (mokko), nipped in at the diagonals."""
    d = np.abs((a + np.pi / 4) % (np.pi / 2) - np.pi / 4)  # 0 on the lobes, pi/4 at the nips
    return 42.4 - 4.6 * np.exp(-((np.pi / 4 - d) / 0.17) ** 2) - 0.9 * (d / (np.pi / 4)) ** 2


def guard_outline(n=48):
    a = np.linspace(0, 2 * np.pi, n, endpoint=False) + np.pi / n
    # Closer together at the nips, where the outline turns.
    a = a - 0.17 * np.sin(4 * (a - np.pi / 4))
    r = guard_radius(a)
    return np.stack([r * np.cos(a), r * np.sin(a)], -1)


def guard_openings(steps=6):
    """Four curling waves cut right through the plate, chasing each other round it."""
    out = []
    for i in range(4):
        mid = np.pi / 4 + i * np.pi / 2
        a = np.linspace(-0.62, 0.55, steps + 1)
        k = np.linspace(0, 1, steps + 1)
        thick = 0.9 + 6.0 * np.sin(np.pi * k ** 0.62) ** 0.9 * (1 - 0.25 * k)
        r = 29.0 + 2.4 * np.sin(k * np.pi * 0.9 - 0.3)
        outer = np.stack([(r + thick / 2) * np.cos(mid + a), (r + thick / 2) * np.sin(mid + a)], -1)
        inner = np.stack([(r - thick / 2) * np.cos(mid + a), (r - thick / 2) * np.sin(mid + a)], -1)
        out.append(np.concatenate([outer, inner[::-1]]))
    return out
