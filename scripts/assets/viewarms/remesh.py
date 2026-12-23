"""
Blender: turns the fine sculpt into an even quad mesh, unwraps it along the glove's seams (the line
between the fabric back and the suede palm) and saves it for bake.py. Args: <work> [quads]
"""
import sys, os
import bpy, bmesh
import numpy as np

args = sys.argv[sys.argv.index("--") + 2:]
work = args[0]
quads = int(args[1]) if len(args) > 1 else 3000
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[sys.argv.index("--") + 1])))
from hand import Joints, glove, gradient  # noqa: E402
from paint import palm_side  # noqa: E402

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=f"{work}/glove_high.obj", forward_axis="Y", up_axis="Z")
obj = bpy.context.selected_objects[0]
bpy.context.view_layer.objects.active = obj
# The import may turn the axes: keep the mesh in the hand's own.
obj.matrix_world.identity()
obj.data.remesh_voxel_size = 1.5
obj.data.use_remesh_preserve_volume = True
print("voxels", bpy.ops.object.voxel_remesh(), len(obj.data.polygons))
print("remesh", bpy.ops.object.quadriflow_remesh(target_faces=quads, use_mesh_symmetry=False, use_preserve_sharp=False, use_preserve_boundary=False, seed=3))
mesh = obj.data
j = Joints(f"{work}/joints.json")
v = np.empty(len(mesh.vertices) * 3); mesh.vertices.foreach_get("co", v); v = v.reshape(-1, 3)
# Remeshing cuts corners: put every vertex back on the solid.
for _ in range(4):
    v -= gradient(lambda q: glove(q, j), v) * np.clip(glove(v, j), -1.5, 1.5)[:, None]
mesh.vertices.foreach_set("co", v.ravel()); mesh.update()

bm = bmesh.new(); bm.from_mesh(mesh); bm.faces.ensure_lookup_table()
centers = np.array([f.calc_center_median() for f in bm.faces])
inner = palm_side(centers, j) < 0
# Lone faces on the wrong side of the line would make ragged islands.
for _ in range(3):
    for f in bm.faces:
        near = [e.link_faces[0] if e.link_faces[1] is f else e.link_faces[1] for e in f.edges if len(e.link_faces) == 2]
        same = sum(inner[n.index] == inner[f.index] for n in near)
        if same <= 1: inner[f.index] = not inner[f.index]
cap = np.array([f.normal.y < -0.8 and c[1] < -58 for f, c in zip(bm.faces, centers)])
# The cuff is cut off along the strap's upper edge: kept on, it would squeeze the fingers.
cuff = centers[:, 1] < -5.5
for e in bm.edges:
    a, b = (e.link_faces[0].index, e.link_faces[1].index) if len(e.link_faces) == 2 else (0, 0)
    e.seam = bool(inner[a] != inner[b] or cap[a] != cap[b] or cuff[a] != cuff[b])
bm.to_mesh(mesh); bm.free()
if not mesh.uv_layers: mesh.uv_layers.new(name="uv")
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
print("unwrap", bpy.ops.uv.unwrap(method="MINIMUM_STRETCH", iterations=40, margin=0.004))
bpy.ops.uv.average_islands_scale()
bpy.ops.uv.pack_islands(margin=0.006, rotate=True)
bpy.ops.object.mode_set(mode="OBJECT")
mesh.calc_loop_triangles()
tris = np.array([t.vertices[:] for t in mesh.loop_triangles]); loops = np.array([t.loops[:] for t in mesh.loop_triangles])
uv = np.empty(len(mesh.loops) * 2); mesh.uv_layers.active.data.foreach_get("uv", uv); uv = uv.reshape(-1, 2)
np.savez(f"{work}/glove_low.npz", verts=v, tris=tris, tri_uv=uv[loops])
bpy.ops.wm.obj_export(filepath=f"{work}/glove_low.obj", export_selected_objects=True, export_materials=False, forward_axis="Y", up_axis="Z")
print(f"{len(v)} vertices, {len(tris)} triangles")
