"""Meshes the glove solid (hand.py) finely, for Blender to remesh. Usage: python sculpt.py <work dir> [step mm]"""
import sys, time
import numpy as np
from scipy import ndimage
from skimage import measure
from hand import Joints, glove

work = sys.argv[1]
step = float(sys.argv[2]) if len(sys.argv) > 2 else 1.4
t0 = time.time()
j = Joints(f"{work}/joints.json")
lo, hi = np.array([-108.0, -66, -72]), np.array([32.0, 222, 98])
axes = [np.arange(lo[k], hi[k], step, dtype=np.float32) for k in range(3)]
field = np.empty([len(a) for a in axes], np.float32)
for i in range(0, len(axes[0]), 8):
    grid = np.stack(np.meshgrid(axes[0][i:i + 8], axes[1], axes[2], indexing="ij"), -1)
    field[i:i + 8] = glove(grid, j)
# Only the hand itself: where parts meet, the solid can leave specks beside it.
parts, _ = ndimage.label(field < 0)
sizes = np.bincount(parts.ravel()); sizes[0] = 0
field[(parts != sizes.argmax()) & (field < 0)] = 0.2
verts, faces, _, _ = measure.marching_cubes(field, 0, spacing=(step,) * 3, allow_degenerate=False)
verts += lo
with open(f"{work}/glove_high.obj", "w") as f:
    f.writelines(f"v {x:.3f} {y:.3f} {z:.3f}\n" for x, y, z in verts)
    f.writelines(f"f {a + 1} {c + 1} {b + 1}\n" for a, b, c in faces)
print(f"{len(verts)} vertices, {len(faces)} faces in {time.time() - t0:.1f} s")
