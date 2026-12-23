"""
The jacket sleeve: a tube of cloth from the cuff over the glove to well past the elbow, in the hand
bone's frame (mm). (turn, y) runs round and along it; the forearm carries it at life size.
"""
import numpy as np
from noise import noise

ROUND, ALONG = 40, 44
CUFF, END = -35.0, -780.0
# The upper arm is seldom seen: it gets the last part of the picture's length.
ARM_END, ARM_SHARE = -440.0, 0.10
CUFF_HEM = -66.0
ELBOW, DROP = -240.3, -7.6


def half_axes(y):
    """Half thickness (x) and half width (z) of the sleeve."""
    ys = [-780, -330, -262, -238, -205, -150, -100, -74, -66, -35]
    rx = np.interp(y, ys, [56, 52, 49, 49.5, 47, 43.5, 38.5, 35.5, 32.5, 31.0])
    rz = np.interp(y, ys, [57, 53, 51, 51.5, 50, 47.5, 43.0, 40.0, 37.0, 36.0])
    return rx, rz


def folds(turn, y):
    """Height of the cloth's folds (mm): slanting rolls that gather at the elbow and behind the cuff."""
    r = 45.0
    c, s = np.cos(turn) * r, np.sin(turn) * r
    slant = y + 0.30 * c + 0.22 * s
    at = lambda k, l: np.stack([c / k, s / k, y / l], -1)
    warp = noise(at(40, 46), 5) * 11 + noise(at(75, 90), 6) * 16
    # Rolls run on round the arm, each swelling and dying away, crossed by a finer set the other way.
    roll = lambda phase, sharp: (0.5 + 0.5 * np.sin(2 * np.pi * phase)) ** sharp
    big = roll((slant + warp) / 25, 1.5) * np.clip(0.5 + 1.1 * noise(at(48, 34), 11), 0, 1.4)
    small = roll((y - 0.42 * c + 0.15 * s - warp * 0.8) / 14.5, 1.3) * np.clip(0.35 + 1.2 * noise(at(30, 24), 23), 0, 1.3)
    loose = noise(at(58, 64), 31)
    gather = 1.0 + 0.9 * np.exp(-((y - ELBOW) / 42) ** 2) + 0.8 * np.exp(-((y + 86) / 17) ** 2)
    cloth = 1 / (1 + np.exp(np.clip((y - CUFF_HEM + 4) / 2.5, -40, 40)))
    return cloth * ((big - 0.3) * 4.0 * gather + (small - 0.25) * 1.9 * gather + loose * 2.6)


def to_v(y):
    """Where along the picture (0 the far end, 1 the cuff) a place along the sleeve is painted."""
    return np.where(y > ARM_END, ARM_SHARE + (1 - ARM_SHARE) * (y - ARM_END) / (CUFF - ARM_END), ARM_SHARE * (y - END) / (ARM_END - END))


def to_y(v):
    return np.where(v > ARM_SHARE, ARM_END + (v - ARM_SHARE) / (1 - ARM_SHARE) * (CUFF - ARM_END), END + v / ARM_SHARE * (ARM_END - END))


def tab(turn, y):
    """0..1 on the cuff's closing tab, at the back of the wrist."""
    around = np.angle(np.exp(1j * (turn - 0.15))) * 34
    dx, dy = np.abs(around) - 21, np.abs(y + 51) - 9.5
    out = np.maximum(dx, dy)
    return 1 / (1 + np.exp(np.clip(out / 0.45, -40, 40)))


def center(y):
    """The arm's axis: straight from wrist to elbow, then on to the shoulder."""
    z = np.where(y > ELBOW, y / ELBOW * DROP, DROP + (y - ELBOW) / (-491.3 - ELBOW) * -DROP)
    return np.stack([np.full_like(z, -3.0) * np.clip(1 + y / 200, 0, 1), y, z], -1)


def surface(turn, y, inset=0.0, detail=True):
    """turn 0 faces the back of the hand (+X), a quarter turn the thumb (+Z)."""
    rx, rz = half_axes(y)
    lift = folds(turn, y) + 2.0 * tab(turn, y) if detail else 0
    # The hem at the cuff's edge and where it is sewn to the sleeve.
    lift = lift + 0.7 * np.exp(-((y + 39) / 3.2) ** 2) + 0.9 * np.exp(-((y - CUFF_HEM) / 2.4) ** 2)
    x, z = np.cos(turn) * (rx + lift - inset), np.sin(turn) * (rz + lift - inset)
    return center(y) + np.stack([x, np.zeros_like(x), z], -1)


def grid():
    """Vertices, triangles and (turn, y) of the tube, its edge turned in over the glove."""
    ys = np.concatenate([[CUFF], np.linspace(-41, -72, 8), CUFF_HEM - 6 - (np.linspace(0, 1, ALONG - 13) ** 1.15)[1:] * (CUFF_HEM - 6 - ARM_END), [-560.0, END]])
    rows = [(-60.0, 5.2), (-37.0, 4.0), (CUFF + 1.0, 1.8)] + [(y, 0.0) for y in ys]
    turn = np.linspace(0, 2 * np.pi, ROUND + 1)
    verts, params = [], []
    for y, inset in rows:
        verts.append(surface(turn, np.full_like(turn, y), inset, inset == 0))
        params.append(np.stack([turn / (2 * np.pi), np.full_like(turn, y)], -1))
    n = ROUND + 1
    tris = []
    for r in range(len(rows) - 1):
        for k in range(ROUND):
            a, b, c, d = r * n + k, r * n + k + 1, (r + 1) * n + k, (r + 1) * n + k + 1
            tris += [(a, c, b), (b, c, d)]
    return np.concatenate(verts), np.array(tris), np.concatenate(params)
