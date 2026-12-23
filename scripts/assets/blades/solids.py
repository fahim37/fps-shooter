"""
Blender: the parts that are cut from plate, the butterfly knife's two handles and tang and the
katana's guard. Outlines from shapes.py are extruded, cut and given real bevelled edges, whose
normals carry the highlight. Writes <work>/solids.npz: per part, triangle corners and normals (mm).
Args: <work>
"""
import os
import sys
import bpy
import bmesh
import numpy as np

args = sys.argv[sys.argv.index("--") + 1:]
work = args[1]
sys.path.insert(0, os.path.dirname(os.path.abspath(args[0])))
import shapes as S  # noqa: E402

bpy.ops.wm.read_factory_settings(use_empty=True)


def prism(points, lo, hi, place):
    """A flat outline (n, 2) pushed from `lo` to `hi`; `place` turns (a, b, depth) into space."""
    bm = bmesh.new()
    a = [bm.verts.new(place(p[0], p[1], lo)) for p in points]
    b = [bm.verts.new(place(p[0], p[1], hi)) for p in points]
    bm.faces.new(a)
    bm.faces.new(b[::-1])
    for i in range(len(points)):
        j = (i + 1) % len(points)
        bm.faces.new((a[i], b[i], b[j], a[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("prism")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("prism", mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def carve(obj, others, how="DIFFERENCE"):
    for other in others:
        m = obj.modifiers.new("cut", "BOOLEAN")
        m.operation, m.object, m.solver = how, other, "EXACT"
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    obj.modifiers.clear()
    obj.data = mesh
    for other in others:
        bpy.data.objects.remove(other)
    # Booleans leave needless points along straight edges.
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.01)
    bmesh.ops.dissolve_limit(bm, angle_limit=0.01, verts=bm.verts, edges=bm.edges)
    bm.to_mesh(mesh)
    bm.free()
    return obj


def finish(obj, name, bevel, segments=1, seen=lambda mid: True):
    """Bevels the hard edges that are `seen`, keeps the flats flat in the shading and saves the triangles."""
    if bevel:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        weight = bm.edges.layers.float.new("bevel_weight_edge")
        for e in bm.edges:
            hard = len(e.link_faces) == 2 and e.calc_face_angle(0) > np.radians(38)
            e[weight] = 1.0 if hard and seen((e.verts[0].co + e.verts[1].co) / 2) else 0.0
            # Where a hard edge is left sharp the shading must break too.
            e.smooth = not hard or e[weight] > 0
        bm.to_mesh(obj.data)
        bm.free()
        m = obj.modifiers.new("bevel", "BEVEL")
        m.width, m.segments, m.limit_method = bevel, segments, "WEIGHT"
        m.use_clamp_overlap, m.harden_normals, m.miter_outer = True, True, "MITER_ARC" if segments > 1 else "MITER_SHARP"
    for p in obj.data.polygons:
        p.use_smooth = True
    if not bevel:
        # Far copies: no bevels, so the hard edges are split.
        m = obj.modifiers.new("split", "EDGE_SPLIT")
        m.split_angle = np.radians(38)
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    mesh.calc_loop_triangles()
    co = np.array([v.co[:] for v in mesh.vertices])
    nor = np.array([n.vector[:] for n in mesh.corner_normals])
    verts = np.array([t.vertices[:] for t in mesh.loop_triangles])
    loops = np.array([t.loops[:] for t in mesh.loop_triangles])
    p, n = co[verts], nor[loops]
    area = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1)
    keep = area > 1e-5
    out[f"{name}_p"], out[f"{name}_n"] = p[keep], n[keep]
    print(name, keep.sum(), "triangles")
    bpy.data.objects.remove(obj)


def handle(which, near):
    """One handle, open, lying above its pin's side of the knife: u back from the pins, w outward, x across."""
    side = S.SIDE[which]
    at = lambda u, w, x: (x, side * w, u)
    body = prism(S.rounded(S.HANDLE_OUTLINE, S.HANDLE_ROUND_OFF if near else 0, 3), -S.WALL[1], S.WALL[1], at)
    # The blade's channel: right through ahead of the back, then open outward, and blocked at the
    # far end where the folded blade leaves room for it.
    back_u, back_w = S.BACK
    block_u, block_w = S.BLOCKS[which]
    channel = [(-30, -20), (back_u, -20), (back_u, back_w), (block_u, back_w), (block_u, block_w), (230, block_w), (230, 40), (-30, 40)]
    cuts = [prism(channel, -S.WALL[0], S.WALL[0], at)]
    if near:
        cuts += [prism(S.slot_outline(a, b), -9, 9, at) for a, b in S.SLOTS]
        cuts.append(prism(S.circle(*S.HOLE, 16), -9, 9, at))
        # Seats for the stops: on the inner edge open, on the outer one half a turn later.
        cuts += [prism(S.circle(S.STOPS, w, S.SEAT, 20), -9, 9, at) for w in (0, 2 * S.ASIDE)]
    carve(body, cuts)
    finish(body, f"{which}_{'near' if near else 'far'}", 0.5 if near else 0, 1,
           # The channel's inner edges are hardly lit: only the outside is worth the triangles.
           lambda m: abs(m.x) > 5)


def tang(near):
    """The blade's root: a boss round each pin's hole, a tail with the rear stop, and the ricasso the grinds start from."""
    at = lambda u, y, x: (x, y, u)
    heel = S.HEEL - S.PIN
    p, r = S.ASIDE, S.BOSS
    # From the spine, back over the upper boss, round the tail and forward under the lower one.
    outline = [(heel, 9.8), (-15.5, 9.8), (-9.0, 12.4), (-4.6, p + r), (3.4, p + r), (r, 13.4), (r, 7.4), (8.4, 4.2), (16.4, 4.2),
               (16.4, -4.2), (8.4, -4.2), (r, -7.4), (r, -13.4), (3.4, -p - r), (-4.6, -p - r), (-9.0, -12.4), (-15.5, -9.6),
               (-18.5, -7.7), (-22.0, -7.7), (-24.5, -9.3), (heel, -9.3)]
    body = prism(S.rounded(outline, [0, 6, 3, 3, 3, 3, 2, 2, 2.6, 2.6, 2, 2, 3, 3, 3, 3, 2, 1.5, 1.5, 0.6, 0] if near else 0, 2), -S.KNIFE_THICK, S.KNIFE_THICK, at)
    if near:
        carve(body, [prism(S.circle(0, y, S.BORE, 18), -9, 9, at) for y in (p, -p)])
    finish(body, f"tang_{'near' if near else 'far'}", 0.3 if near else 0, 1)


def guard(near):
    cx, cy = S.GUARD_MID
    at = lambda x, y, z: (x + cx, y + cy, z)
    lo, hi = S.GUARD_FACE
    body = prism(S.guard_outline(60 if near else 20), lo, hi, at)
    if near:
        carve(body, [prism(h, lo - 3, hi + 3, at) for h in S.guard_openings(8)])
    finish(body, f"guard_{'near' if near else 'far'}", 0.7 if near else 0)


out = {}
for near in (True, False):
    guard(near)
    tang(near)
    handle("safe", near)
    handle("bite", near)
np.savez(f"{work}/solids.npz", **out)
