"""
Blender: bakes the ambient occlusion of the assembled weapons into <work>/<atlas>_ao.png, a value
per texel of build.py's layout. Args: <work>
"""
import sys
import bpy
import numpy as np

work = sys.argv[sys.argv.index("--") + 2]
data = np.load(f"{work}/mesh.npz")
SIZE = {"katana": (1024, 1024), "scabbard": (1024, 512), "knife": (1024, 512)}
GROUPS = {"katana": ["katana"], "scabbard": ["scabbard"], "knife": ["knife_blade", "knife_safe", "knife_bite"]}

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device, scene.cycles.samples = "CPU", 96
scene.world = bpy.data.worlds.new("world")
scene.render.bake.margin = 6
scene.render.bake.use_clear = False
# How far (mm) a surface still shades its neighbours.
scene.world.light_settings.distance = 9

for atlas, groups in GROUPS.items():
    w, h = SIZE[atlas]
    image = bpy.data.images.new(atlas, w, h, alpha=False, float_buffer=True)
    image.colorspace_settings.name = "Non-Color"
    image.generated_color = (1, 1, 1, 1)
    material = bpy.data.materials.new(atlas)
    material.use_nodes = True
    node = material.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    material.node_tree.nodes.active = node
    objects = []
    for name in groups:
        p, uv, hidden = (data[f"{name}_near_{k}"] for k in ("p", "uv", "mirrored"))
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(p.reshape(-1, 3).tolist(), [], np.arange(len(p) * 3).reshape(-1, 3).tolist())
        layer = mesh.uv_layers.new(name="uv")
        at = uv / [w, h]
        at[..., 1] = 1 - at[..., 1]
        # Mirrored halves share texels: only one of each pair is baked.
        at[hidden] += 5
        layer.data.foreach_set("uv", at.reshape(-1).astype(np.float32))
        mesh.materials.append(material)
        obj = bpy.data.objects.new(name, mesh)
        scene.collection.objects.link(obj)
        objects.append(obj)
    for obj in objects:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type="AO")
    pixels = np.empty(w * h * 4, np.float32)
    image.pixels.foreach_get(pixels)
    np.save(f"{work}/{atlas}_ao.npy", pixels.reshape(h, w, 4)[::-1, :, 0])
    for obj in objects:
        bpy.data.objects.remove(obj)
    print(atlas, "occlusion", pixels.reshape(-1, 4)[:, 0].mean())
