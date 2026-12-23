"""What the glove is made of at any point of its surface (hand frame, mm): used by remesh.py and bake.py."""
import numpy as np
from hand import CHAINS, FINGERS, RADII, along, finger, length, palm


def lead(p, j):
    """Which part each point belongs to: 0-3 the fingers, 4 the thumb, 5 the palm; and how far along that finger."""
    d = np.stack([finger(p, j, f) for f in CHAINS] + [palm(p, j)], -1)
    t = np.stack([along(p, j.chain[f])[0] for f in CHAINS], -1)
    # Short of its knuckle a finger is palm; the thumb is its own nearly down to the wrist.
    d[..., :5] += np.maximum(0, np.array([-4, -4, -4, -4, 12.0]) - t) * 0.6
    return np.argmin(d, -1), t, d


def palm_side(p, j):
    """Signed distance-like: below 0 on the suede palm and finger pads, above 0 on the fabric back; 0 is the seam."""
    part, _, d = lead(p, j)
    out = p[..., 0] + 9.0
    # Blended widely: at the root of the thumb its sides and the palm's do not quite agree.
    w = np.exp(-(d - d.min(-1, keepdims=True)) / 5)
    w /= w.sum(-1, keepdims=True)
    total = out * w[..., 5]
    for i, f in enumerate(CHAINS):
        _, at, _ = along(p, j.chain[f])
        total = total + ((p - at) @ j.back[f] + 1.0) * w[..., i]
    return total
