import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { Document, type Material, type Node } from "@gltf-transform/core";
import { GENERATED, PUBLIC_MODELS, writeGLB, writeJSON } from "./common";

/**
 * The katana with its scabbard and the butterfly knife: our own models, written as formulas. The
 * work happens in scripts/assets/blades (Python with numpy, scipy and Pillow, and Blender for the
 * cut solids and the ambient occlusion); this packs the result. With `work` any folder:
 *
 *   scripts/assets/viewarms/blender.ps1 <scripts/assets/blades/solids.py> work   handles, tang and guard
 *   python scripts/assets/blades/build.py work                                    both weapons put together
 *   scripts/assets/viewarms/blender.ps1 <scripts/assets/blades/shade.py> work    ambient occlusion
 *   python scripts/assets/blades/paint.py work                                    the textures
 *   npx tsx scripts/import-assets.ts melee work                                   this
 *
 * Weapon space is the guns': the hand's hold at the origin, the blade toward -Z, the cutting edge
 * down (-Y), the flats facing ±X. Rebake the grips afterwards if a handle changed (scripts/dev/grip-bake.ts).
 */
interface Surface { atlas: string; position: number[]; normal: number[]; uv: number[]; index: number[] }

/** Where each moving part's origin is (m). The rest of a weapon keeps the weapon's own. */
type Origins = Record<string, V3>;
type V3 = readonly [number, number, number];

const QUALITY = { base: 82, normal: 84, orm: 76 };

export async function importMelee() {
  const work = process.argv.slice(2).find((arg) => arg !== "melee");
  if (!work || !fs.existsSync(path.join(work, "blades.json"))) throw new Error("usage: import-assets.ts melee <work folder of scripts/assets/blades>");
  const { pins, ...surfaces } = JSON.parse(fs.readFileSync(path.join(work, "blades.json"), "utf8")) as { pins: { safe: V3; bite: V3 } } & Record<string, Surface>;
  const meta = JSON.parse(fs.readFileSync(path.join(GENERATED, "weapons-meta.json"), "utf8"));

  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  const texture = async (atlas: string, map: keyof typeof QUALITY) => doc.createTexture(`${atlas}_${map}`).setMimeType("image/webp")
    .setImage(new Uint8Array(await sharp(path.join(work, `${atlas}_${map}.png`)).webp({ quality: QUALITY[map], effort: 6 }).toBuffer()));
  const materials = new Map<string, Material>();
  for (const atlas of new Set(Object.values(surfaces).map((s) => s.atlas))) {
    const orm = await texture(atlas, "orm");
    materials.set(atlas, doc.createMaterial(`Blade_${atlas}`).setMetallicFactor(1).setRoughnessFactor(1)
      .setBaseColorTexture(await texture(atlas, "base")).setNormalTexture(await texture(atlas, "normal"))
      .setMetallicRoughnessTexture(orm).setOcclusionTexture(orm));
  }

  const mesh = (name: string, s: Surface) => {
    const prim = doc.createPrimitive().setMaterial(materials.get(s.atlas)!)
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(new Float32Array(s.position)).setBuffer(buffer))
      .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(new Float32Array(s.normal)).setBuffer(buffer))
      .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(new Float32Array(s.uv)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(new Uint16Array(s.index)).setBuffer(buffer));
    return doc.createNode(`${name}_mesh`).setMesh(doc.createMesh(name).addPrimitive(prim));
  };
  const weapon = (name: string, body: Surface, parts: Record<string, Surface>, origins: Origins): Node => {
    const node = doc.createNode(name).addChild(mesh(`${name}_body`, body));
    // The mesh hangs under a node of its own, so packing it tightly leaves the part's origin alone.
    for (const [part, surface] of Object.entries(parts)) {
      node.addChild(doc.createNode(`${name}_${part}`).setTranslation([...origins[part]]).addChild(mesh(`${name}_${part}`, surface)));
    }
    scene.addChild(node);
    return node;
  };
  const count = (...list: Surface[]) => list.reduce((n, s) => n + s.index.length / 3, 0);

  const knife: Origins = pins;
  const sword: Origins = { scabbard: [0, 0, meta.katana.guard] };
  const s = surfaces;
  weapon("knife_near", s.knife_blade_near, { safe: s.knife_safe_near, bite: s.knife_bite_near }, knife);
  // At range nobody sees a handle turn, so it stays part of the knife: fewer draws per player.
  weapon("knife", joined(s.knife_blade_far, moved(s.knife_safe_far, knife.safe), moved(s.knife_bite_far, knife.bite)), {}, knife);
  weapon("katana_near", s.katana_near, { scabbard: s.scabbard_near }, sword);
  weapon("katana", s.katana_far, { scabbard: s.scabbard_far }, sword);

  // The hand poses and clips were made for these lengths: a model that drifts from them is a mistake.
  for (const [id, z] of [["knife", ends(s.knife_blade_near, moved(s.knife_bite_near, knife.bite))], ["katana", ends(s.katana_near)]] as const) {
    const off = Math.max(Math.abs(z[0] - meta[id].min[2]), Math.abs(z[1] - meta[id].max[2]));
    if (off > 0.001) throw new Error(`${id}: runs from ${z.join(" to ")} m, not ${meta[id].min[2]} to ${meta[id].max[2]} as weapons-meta.json says`);
  }
  // The handles turn about the model's own pins; which way round and how far is the animations' business.
  for (const part of ["safe", "bite"] as const) meta.knife.hinges[part].pivot = pins[part];
  // BLADES_OUT=folder tries a model out without touching the game's.
  const trial = process.env.BLADES_OUT;
  const size = await writeGLB(doc, path.join(trial ?? PUBLIC_MODELS, "blades.glb"));
  writeJSON(path.join(trial ?? GENERATED, "weapons-meta.json"), meta);
  console.log(`[melee] knife near ${count(s.knife_blade_near, s.knife_safe_near, s.knife_bite_near)} tris, far ${count(s.knife_blade_far, s.knife_safe_far, s.knife_bite_far)}`);
  console.log(`[melee] katana near ${count(s.katana_near, s.scabbard_near)} tris, far ${count(s.katana_far, s.scabbard_far)}; blades.glb ${(size / 1024).toFixed(0)} KB`);
}

function moved(s: Surface, by: V3): Surface {
  return { ...s, position: s.position.map((v, i) => v + by[i % 3]) };
}

function joined(...list: Surface[]): Surface {
  const out: Surface = { atlas: list[0].atlas, position: [], normal: [], uv: [], index: [] };
  for (const s of list) {
    const start = out.position.length / 3;
    for (const i of s.index) out.index.push(i + start);
    for (const v of s.position) out.position.push(v);
    for (const v of s.normal) out.normal.push(v);
    for (const v of s.uv) out.uv.push(v);
  }
  return out;
}

/** The foremost and rearmost points along the weapon (m). */
function ends(...list: Surface[]) {
  let lo = Infinity, hi = -Infinity;
  for (const { position } of list) for (let i = 2; i < position.length; i += 3) { lo = Math.min(lo, position[i]); hi = Math.max(hi, position[i]); }
  return [lo, hi];
}
