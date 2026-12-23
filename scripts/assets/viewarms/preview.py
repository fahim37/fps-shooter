"""Blender: clay renders of a mesh from several sides, on one sheet. Args: <work> <mesh.obj> <out.png> [back,palm,thumb,...]"""
import sys, math, os
import bpy
import numpy as np
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 2:]
work, mesh, out = args[0], args[1], args[2]
SIDES = {"back": (1, 0, 0), "palm": (-1, 0, 0), "thumb": (0.15, 0.1, 1), "pinky": (0.2, 0, -1), "tips": (0.35, 1, 0.25), "three": (0.8, 0.5, 0.7), "under": (-0.8, 0.3, 0.7), "wrist": (0.7, -0.8, 0.5)}
sides = args[3].split(",") if len(args) > 3 else ["back", "palm", "thumb", "three", "under", "wrist"]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=mesh, forward_axis="Y", up_axis="Z")
obj = bpy.context.selected_objects[0]
for poly in obj.data.polygons: poly.use_smooth = True
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
shade = scene.display.shading
shade.light = "STUDIO"; shade.show_cavity = True; shade.cavity_type = "BOTH"; shade.color_type = "SINGLE"; shade.single_color = (0.55, 0.55, 0.5)
scene.render.resolution_x = scene.render.resolution_y = 620
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scene.collection.objects.link(cam); scene.camera = cam
cam.data.type = "ORTHO"; cam.data.clip_end = 5000
box = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
mid = sum(box, Vector()) / 8
cam.data.ortho_scale = max((c - mid).length for c in box) * 1.7
tiles = []
for side in sides:
    d = Vector(SIDES[side]).normalized()
    up = Vector((0, 1, 0)) if abs(d.y) < 0.9 else Vector((1, 0, 0))
    z = d; x = up.cross(z).normalized(); y = z.cross(x)
    m = cam.matrix_world.copy(); m.identity()
    for i in range(3): m[i][0], m[i][1], m[i][2], m[i][3] = x[i], y[i], z[i], (mid + d * 1000)[i]
    cam.matrix_world = m
    path = os.path.join(work, f"_view_{side}.png")
    scene.render.filepath = path; bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path); w, h = img.size
    px = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(px); tiles.append(px.reshape(h, w, 4))
    os.remove(path)
cols = 3
rows = math.ceil(len(tiles) / cols); h, w = tiles[0].shape[:2]
sheet = np.ones((rows * h, cols * w, 4), np.float32)
for i, t in enumerate(tiles):
    r, c = divmod(i, cols); y0 = (rows - 1 - r) * h
    a = t[..., 3:4]; sheet[y0:y0 + h, c * w:(c + 1) * w, :3] = t[..., :3] * a + 0.75 * (1 - a)
img = bpy.data.images.new("sheet", cols * w, rows * h); img.pixels.foreach_set(sheet.ravel()); img.filepath_raw = out; img.file_format = "PNG"; img.save()
print("wrote", out)
