import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { Document } from "@gltf-transform/core";
import { PUBLIC_MODELS, writeGLB } from "./common";

/**
 * The first-person arms: our own glove and sleeve, sculpted in code round the soldier's joints.
 * The work happens in scripts/assets/viewarms (Python with numpy, scipy, scikit-image and Pillow,
 * and Blender for the remesh and unwrap); this packs the result. With the dev server running and
 * `work` any folder:
 *
 *   npx tsx scripts/assets/viewarms/joints.ts work/joints.json     the joints to build round
 *   python scripts/assets/viewarms/sculpt.py work                  the glove as a solid, meshed finely
 *   scripts/assets/viewarms/blender.ps1 <remesh.py> work           even quads, unwrapped along the seams
 *   python scripts/assets/viewarms/bake.py work                    skin weights and textures
 *   npx tsx scripts/import-assets.ts viewarms work                 this
 *
 * Rebake the grips afterwards (scripts/dev/grip-bake.ts): they are solved on this glove.
 */
interface Arm { bones: string[]; position: number[]; normal: number[]; uv: number[]; joints: number[]; weights: number[]; index: number[] }

const TEXTURE_QUALITY = 86;

export async function importViewArms() {
  const work = process.argv.slice(2).find((arg) => arg !== "viewarms");
  if (!work || !fs.existsSync(path.join(work, "viewarms.json"))) throw new Error("usage: import-assets.ts viewarms <work folder of scripts/assets/viewarms>");
  const arm = JSON.parse(fs.readFileSync(path.join(work, "viewarms.json"), "utf8")) as Arm;
  const count = arm.position.length / 3, bones = arm.bones.length;
  // The left arm is the right one mirrored in X, as the two hand bones' frames are; its faces turn over.
  const mirror = (v: number[]) => v.map((x, i) => (i % 3 === 0 ? -x : x));
  const turned = arm.index.flatMap((_, i) => (i % 3 === 0 ? [arm.index[i] + count, arm.index[i + 2] + count, arm.index[i + 1] + count] : []));

  const doc = new Document();
  const buffer = doc.createBuffer();
  const accessor = (type: "VEC2" | "VEC3" | "VEC4" | "SCALAR", array: Float32Array | Uint8Array | Uint16Array) =>
    doc.createAccessor().setType(type).setArray(array as Float32Array<ArrayBuffer>).setBuffer(buffer);
  // Shade and roughness are soft: half the size saves graphics memory that office PCs are short of.
  const texture = async (name: string) => doc.createTexture(`ViewArms_${name}`).setMimeType("image/webp")
    .setImage(new Uint8Array(await sharp(path.join(work, `${name}.png`)).resize(name === "orm" ? 1024 : 2048).webp({ quality: name === "normal" ? 90 : TEXTURE_QUALITY, alphaQuality: 100 }).toBuffer()));
  // Named as the soldier's own materials are, so the team colours its cloth (the alpha marks it).
  const material = doc.createMaterial("Soldier_ViewArms").setMetallicFactor(0).setRoughnessFactor(1)
    .setBaseColorTexture(await texture("base")).setNormalTexture(await texture("normal"));
  const orm = await texture("orm");
  material.setOcclusionTexture(orm).setMetallicRoughnessTexture(orm);
  const prim = doc.createPrimitive().setMaterial(material)
    .setAttribute("POSITION", accessor("VEC3", new Float32Array([...arm.position, ...mirror(arm.position)])))
    .setAttribute("NORMAL", accessor("VEC3", new Float32Array([...arm.normal, ...mirror(arm.normal)])))
    .setAttribute("TEXCOORD_0", accessor("VEC2", new Float32Array([...arm.uv, ...arm.uv])))
    .setAttribute("JOINTS_0", accessor("VEC4", new Uint8Array([...arm.joints, ...arm.joints.map((b) => b + bones)])))
    .setAttribute("WEIGHTS_0", accessor("VEC4", new Float32Array([...arm.weights, ...arm.weights])))
    .setIndices(accessor("SCALAR", new Uint16Array([...arm.index, ...turned])));
  // No skin of its own: the game binds it to the soldier's skeleton (game/client/player/viewArms.ts).
  const node = doc.createNode("ViewArms").setMesh(doc.createMesh("ViewArms").addPrimitive(prim))
    .setExtras({ bones: [...arm.bones.map((b) => `${b}_r`), ...arm.bones.map((b) => `${b}_l`)] });
  doc.createScene().addChild(node);
  const size = await writeGLB(doc, path.join(PUBLIC_MODELS, "viewarms.glb"));
  console.log(`viewarms: ${count * 2} vertices, ${(arm.index.length * 2) / 3} triangles, ${(size / 1024).toFixed(0)} KB`);
}
