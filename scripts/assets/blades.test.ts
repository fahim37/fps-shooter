import fs from "node:fs";
import path from "node:path";
import { NodeIO, type Node } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { beforeAll, describe, expect, it } from "vitest";

// The butterfly knife as the player holds it, folded a little at a time about the pins the game
// uses. BLADES_OUT=folder checks a trial model (scripts/assets/blades.ts) instead of the game's.
const MM = 1000;
const trial = process.env.BLADES_OUT;
const MODEL = path.join(trial ?? path.resolve(__dirname, "../../public/models"), "blades.glb");
const META = path.join(trial ?? path.resolve(__dirname, "../../game/shared/generated"), "weapons-meta.json");

type Part = "body" | "safe" | "bite";
const mesh = {} as Record<Part, MeshBVH>;
let turn: (part: Part, fold: number) => THREE.Matrix4;

/**
 * A part's triangles (mm) in its own frame: a handle's about its pin, the blade's in the knife's.
 * Packing rounds a sliver here and there down to a line, which no one sees but which the
 * intersection test finds touching everything: those are left out.
 */
function surface(node: Node) {
  const positions: number[] = [], corners = [0, 1, 2].map(() => new THREE.Vector3()), triangle = new THREE.Triangle(...corners);
  node.traverse((n) => {
    const m = new THREE.Matrix4().fromArray(n.getWorldMatrix());
    for (const prim of n.getMesh()?.listPrimitives() ?? []) {
      const pos = prim.getAttribute("POSITION")!, index = prim.getIndices()!;
      for (let i = 0; i < index.getCount(); i += 3) {
        corners.forEach((v, k) => v.fromArray(pos.getElement(index.getScalar(i + k), [0, 0, 0])).applyMatrix4(m).multiplyScalar(MM));
        if (triangle.getArea() > 1e-9) for (const v of corners) positions.push(v.x, v.y, v.z);
      }
    }
  });
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
}

beforeAll(async () => {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const doc = await io.read(MODEL);
  const { hinges } = JSON.parse(fs.readFileSync(META, "utf8")).knife as { hinges: Record<string, { pivot: number[]; axis: number[]; closed: number }> };
  const knife = doc.getRoot().listScenes()[0].listChildren().find((n) => n.getName() === "knife_near")!;
  for (const part of ["body", "safe", "bite"] as const) {
    const geometry = surface(knife.listChildren().find((n) => n.getName().startsWith(`knife_near_${part}`))!);
    if (part !== "body") {
      const [x, y, z] = hinges[part].pivot;
      geometry.translate(-x * MM, -y * MM, -z * MM);
    }
    mesh[part] = new MeshBVH(geometry);
    // Found there by the other part's search: without it every triangle would be tried against every other.
    (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = mesh[part];
  }
  turn = (part, fold) => {
    if (part === "body") return new THREE.Matrix4();
    const { pivot, axis, closed } = hinges[part];
    return new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(...axis), fold * closed).setPosition(pivot[0] * MM, pivot[1] * MM, pivot[2] * MM);
  };
});

/** From open to shut, two degrees at a time. */
const folds = Array.from({ length: 91 }, (_, i) => i / 90);

/** Whether any triangle of one part cuts one of another. */
function cut(a: Part, foldA: number, b: Part, foldB: number) {
  return mesh[a].intersectsGeometry(mesh[b].geometry, turn(a, foldA).invert().multiply(turn(b, foldB)));
}

/** The least distance between two parts that do not cut each other (mm). */
function gap(a: Part, foldA: number, b: Part, foldB: number) {
  return mesh[a].closestPointToGeometry(mesh[b].geometry, turn(a, foldA).invert().multiply(turn(b, foldB)))!.distance;
}

/** Folds the knife through; `at` says how far each handle is. Returns every cut, and prints the least room there was. */
function sweep(at: (k: number) => [safe: number, bite: number]) {
  const room = { "between the handles": Infinity, "safe to blade": Infinity, "bite to blade": Infinity }, cuts: string[] = [];
  folds.forEach((k, i) => {
    const [s, b] = at(k);
    const pairs: [keyof typeof room, Part, number, Part, number][] = [
      ["between the handles", "safe", s, "bite", b], ["safe to blade", "body", 0, "safe", s], ["bite to blade", "body", 0, "bite", b]];
    for (const [name, p, foldP, q, foldQ] of pairs) {
      if (cut(p, foldP, q, foldQ)) cuts.push(`${name} at ${i * 2} degrees`);
      else if (i % 15 === 0) room[name] = Math.min(room[name], gap(p, foldP, q, foldQ));
    }
  });
  if (trial) console.log(Object.entries(room).map(([name, mm]) => `${name} ${mm.toFixed(2)} mm`).join(", "));
  return cuts;
}

describe("the butterfly knife folds without its parts cutting each other", () => {
  it("both handles together", () => { expect(sweep((k) => [k, k])).toEqual([]); }, 120_000);
  it("the safe handle alone, the other open", () => { expect(sweep((k) => [k, 0])).toEqual([]); }, 120_000);
  it("the safe handle alone, the other shut", () => { expect(sweep((k) => [k, 1])).toEqual([]); }, 120_000);
  it("the bite handle alone, the other open", () => { expect(sweep((k) => [0, k])).toEqual([]); }, 120_000);
  it("the bite handle alone, the other shut", () => { expect(sweep((k) => [1, k])).toEqual([]); }, 120_000);

  it("the pins stop each handle a degree or two past open and past shut", () => {
    for (const part of ["safe", "bite"] as const) {
      expect(cut("body", 0, part, -2.5 / 180), `${part} past open`).toBe(true);
      expect(cut("body", 0, part, 1 + 2.5 / 180), `${part} past shut`).toBe(true);
    }
  });

  it("shut, the blade lies inside the handles", () => {
    const box = new THREE.Box3(), part = new THREE.Box3(), blade = new THREE.Box3();
    for (const name of ["safe", "bite"] as const) box.union(part.setFromBufferAttribute(mesh[name].geometry.getAttribute("position") as THREE.BufferAttribute).applyMatrix4(turn(name, 1)));
    const pos = mesh.body.geometry.getAttribute("position"), v = new THREE.Vector3();
    // From the ricasso to the tip.
    for (let i = 0; i < pos.count; i++) if (v.fromBufferAttribute(pos, i).z < -90) blade.expandByPoint(v);
    expect(box.containsBox(blade)).toBe(true);
  });
});
