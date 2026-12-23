import * as THREE from "three";
import type { CharacterInstance, CharacterTemplate, ViewArmsModel } from "../assets/characters";

/**
 * The arms first person shows: our own glove and sleeve (scripts/assets/viewarms.ts), worn on the
 * soldier's skeleton in place of the third-person ones, which are too coarse and bulky to be seen
 * this close. Grips are solved with these same hands (gripSolver.ts).
 */
export const VIEW_ARMS = "ViewArms";
/** Hands are drawn this much smaller than the soldier's bones, which were made for bulky gloves. */
const VIEW_HAND_SCALE = 0.89;
/**
 * From the first-person right hand's bone to the soldier's, both palms on the same spot, in the
 * hand's own frame (m): the soldier's glove is that much thicker. The left mirrors it in X.
 */
export const BODY_HAND_OFFSET = [0.016, -0.007, 0] as const;

/** Per body: where the arm bones were at rest, seen from the hand bone the model was built in. */
const restPoses = new WeakMap<CharacterTemplate, THREE.Matrix4[]>();
const _at = new THREE.Vector3(), _turn = new THREE.Quaternion(), _scale = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);

function inverses(template: CharacterTemplate, model: ViewArmsModel) {
  let list = restPoses.get(template);
  if (list) return list;
  template.scene.updateMatrixWorld(true);
  const bones = new Map<string, THREE.Object3D>();
  template.scene.traverse((o) => { if ((o as THREE.Bone).isBone) bones.set(o.name, o); });
  const hands = new Map(["l", "r"].map((side) => {
    bones.get(`hand_${side}`)!.matrixWorld.decompose(_at, _turn, _scale);
    return [side, new THREE.Matrix4().compose(_at, _turn, _one)];
  }));
  list = model.bones.map((name) => bones.get(name)!.matrixWorld.clone().invert().multiply(hands.get(name.slice(-1))!));
  restPoses.set(template, list);
  return list;
}

/** Puts the first-person arms on a body, hiding everything else of it. */
export function wearViewArms(inst: CharacterInstance, material: (src: THREE.MeshStandardMaterial) => THREE.Material = (m) => m) {
  for (const side of ["l", "r"]) inst.bones.get(`hand_${side}`)?.scale.multiplyScalar(VIEW_HAND_SCALE);
  const model = inst.template.viewArms;
  for (const m of inst.meshes) m.visible = !model && /Arms/.test(m.name);
  if (!model) return;
  const mesh = new THREE.SkinnedMesh(model.geometry, material(model.material));
  mesh.name = VIEW_ARMS;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  inst.root.add(mesh);
  mesh.bind(new THREE.Skeleton(model.bones.map((name) => inst.bones.get(name)!), inverses(inst.template, model)), new THREE.Matrix4());
  inst.meshes.push(mesh);
}
