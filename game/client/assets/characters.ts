import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { loadGLTF } from "./loaders";
import { TEAM_COLORS } from "../../shared/constants";
import type { ShowoffId } from "../../shared/showcase";

/** Bones driven by the upper-body (aim/reload/shoot) layer; the rest follow locomotion. */
const LOWER_BONES = new Set(["root", "pelvis", "thigh_l", "calf_l", "foot_l", "ball_l", "thigh_r", "calf_r", "foot_r", "ball_r"]);

export type ClipName =
  | ShowoffId
  | "idle" | "walk" | "jog" | "sprint" | "crouchIdle" | "crouchWalk" | "jumpStart" | "jumpLoop" | "jumpLand"
  | "death" | "hitChest" | "hitHead" | "pistolIdle" | "aimNeutral" | "aimUp" | "aimDown" | "reload" | "shoot"
  | "roll" | "dance" | "throw" | "knockback" | "slideStart" | "slideLoop" | "slideExit" | "idleFoldArms";

export interface CharacterTemplate {
  scene: THREE.Group;
  /** Full-body clips, retargeted to this body's proportions. */
  full: Map<ClipName, THREE.AnimationClip>;
  /** Clips restricted to lower-body / upper-body bones for layering. */
  lower: Map<ClipName, THREE.AnimationClip>;
  upper: Map<ClipName, THREE.AnimationClip>;
  /** The arms first person shows (matches only). */
  viewArms?: ViewArmsModel;
}

/** First-person arms, both in one mesh: each arm in its own hand bone's rest frame (m), skinned to `bones` in order. */
export interface ViewArmsModel { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; bones: string[] }

/** The one playable character, the tactical soldier (scripts/assets/soldier.ts). */
const MODEL = "/models/soldier.glb";
/** The lobby shows it up close, so it gets the full-detail build. */
const LOBBY_MODEL = "/models/soldier_hq.glb";
/** Our own glove and sleeve for first person (scripts/assets/viewarms.ts). */
const VIEW_ARMS_MODEL = "/models/viewarms.glb";

let template: Promise<CharacterTemplate> | null = null;
let lobbyTemplate: Promise<CharacterTemplate> | null = null;
let lobbyRigTemplate: Promise<CharacterTemplate> | null = null;

/** Lobby requests only the body and four showoff clips, never combat/world assets. */
export function loadLobbyCharacter() {
  if (!lobbyTemplate) {
    const promise = lobbyTemplate = Promise.all([loadGLTF(LOBBY_MODEL), loadGLTF("/models/lobby-anims.glb")])
      .then(([character, animations]) => makeTemplate(character.scene, animations.animations, findBone(animations.scene, "pelvis")!.position.clone()));
    void promise.catch(() => { if (lobbyTemplate === promise) lobbyTemplate = null; });
  }
  return lobbyTemplate;
}

/**
 * The lobby's detailed soldier with the match's clips added, so a blade can be held and worked on
 * the lobby stage by the same rig as in a match. The body is shared with the lobby's own template.
 */
export function loadLobbyRigCharacter() {
  if (!lobbyRigTemplate) {
    const promise = lobbyRigTemplate = Promise.all([loadLobbyCharacter(), loadGLTF("/models/anims.glb")]).then(([lobby, anims]) => {
      const match = retarget(lobby.scene, anims.animations, findBone(anims.scene, "pelvis")!.position.clone());
      // As in a match, its own clips win over the lobby's of the same name.
      const join = <T>(a: Map<ClipName, T>, b: Map<ClipName, T>) => new Map([...a, ...b]);
      return { scene: lobby.scene, full: join(lobby.full, match.full), lower: join(lobby.lower, match.lower), upper: join(lobby.upper, match.upper) };
    });
    void promise.catch(() => { if (lobbyRigTemplate === promise) lobbyRigTemplate = null; });
  }
  return lobbyRigTemplate;
}

export function loadCharacter() {
  return (template ??= Promise.all([
    loadGLTF(MODEL),
    loadGLTF("/models/anims.glb"),
    // Emotes reuse the lobby's showoff clips (usually cached from the lobby already).
    loadGLTF("/models/lobby-anims.glb"),
    loadGLTF(VIEW_ARMS_MODEL),
  ]).then(([character, anims, lobby, arms]) => {
    const animPelvis = findBone(anims.scene, "pelvis")!.position.clone();
    const names = new Set(anims.animations.map((clip) => clip.name));
    const clips = [...anims.animations, ...lobby.animations.filter((clip) => !names.has(clip.name))];
    return { ...makeTemplate(character.scene, clips, animPelvis), viewArms: viewArmsModel(arms.scene) };
  }));
}

function viewArmsModel(scene: THREE.Object3D): ViewArmsModel {
  scene.updateMatrixWorld(true);
  let mesh: THREE.Mesh | undefined;
  scene.traverse((o) => { if (!mesh && (o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh; });
  const src = mesh!.geometry, geometry = new THREE.BufferGeometry();
  // Back to plain floats: the packed positions only make sense under the node's own transform.
  for (const [name, a] of Object.entries(src.attributes) as [string, THREE.BufferAttribute][]) {
    if (name === "skinIndex") { geometry.setAttribute(name, a); continue; }
    const f = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) f[i * a.itemSize + k] = a.getComponent(i, k);
    geometry.setAttribute(name, new THREE.BufferAttribute(f, a.itemSize));
  }
  geometry.setIndex(src.getIndex());
  geometry.applyMatrix4(mesh!.matrixWorld);
  let holder: THREE.Object3D | null = mesh!;
  while (holder && !holder.userData.bones) holder = holder.parent;
  return { geometry, material: mesh!.material as THREE.MeshStandardMaterial, bones: holder!.userData.bones as string[] };
}

function findBone(root: THREE.Object3D, name: string) {
  let found: THREE.Object3D | undefined;
  root.traverse((o) => { if (!found && o.name === name) found = o; });
  return found;
}

function makeTemplate(scene: THREE.Group, clips: THREE.AnimationClip[], animPelvis: THREE.Vector3): CharacterTemplate {
  const { full, lower, upper } = retarget(scene, clips, animPelvis);
  mergeParts(scene);
  scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
    }
  });
  return { scene, full, lower, upper };
}

/** Clips fitted to this body, whole and split into the lower- and upper-body layers. */
function retarget(scene: THREE.Object3D, clips: THREE.AnimationClip[], animPelvis: THREE.Vector3) {
  const pelvis = findBone(scene, "pelvis")!;
  // The clips were authored on the mannequin; scale pelvis translation to this body's hip height.
  const ratio = pelvis.position.length() / animPelvis.length();
  const full = new Map<ClipName, THREE.AnimationClip>();
  const lower = new Map<ClipName, THREE.AnimationClip>();
  const upper = new Map<ClipName, THREE.AnimationClip>();
  for (const src of clips) {
    const clip = src.clone();
    for (const track of clip.tracks) {
      if (track.name === "pelvis.position") {
        const v = track.values;
        for (let i = 0; i < v.length; i++) v[i] *= ratio;
      }
    }
    const name = clip.name as ClipName;
    full.set(name, clip);
    lower.set(name, filterClip(clip, (bone) => LOWER_BONES.has(bone)));
    upper.set(name, filterClip(clip, (bone) => !LOWER_BONES.has(bone)));
  }
  return { full, lower, upper };
}

function filterClip(clip: THREE.AnimationClip, keep: (bone: string) => boolean) {
  const tracks = clip.tracks.filter((t) => keep(t.name.split(".")[0]));
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

const teamMaterials = new Map<string, THREE.Material>();

/** The soldier tinted per team: the albedo's alpha marks the cloth (jacket, trousers, helmet cover). */
export function outfitMaterial(src: THREE.MeshStandardMaterial, team: number) {
  const key = `${src.uuid}:${team}`;
  let m = teamMaterials.get(key);
  if (!m) {
    const c = src.clone();
    if (team > 0) {
      const tint = new THREE.Color(TEAM_COLORS[team]);
      // Blend toward the team color only on the cloth (bright, saturated areas of the texture).
      c.onBeforeCompile = (shader) => {
        shader.uniforms.uTeam = { value: tint };
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform vec3 uTeam;")
          .replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            {
              // The olive cloth is nearly grey, so the mask alone decides what is cloth.
              float l = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
              float cloth = smoothstep(0.7, 0.95, diffuseColor.a);
              diffuseColor.rgb = mix(diffuseColor.rgb, uTeam * (l * 3.0 + 0.04), cloth * 0.6);
            }`,
          );
      };
      c.customProgramCacheKey = () => `team${team}`;
    }
    m = c;
    teamMaterials.set(key, m);
  }
  return m;
}

export interface CharacterInstance {
  root: THREE.Group;
  bones: Map<string, THREE.Bone>;
  meshes: THREE.SkinnedMesh[];
  template: CharacterTemplate;
}

/** Deep-clones a character (skeleton included) and applies the team outfit. */
export function instantiateCharacter(template: CharacterTemplate, team: number): CharacterInstance {
  const root = cloneSkinned(template.scene) as THREE.Group;
  const bones = new Map<string, THREE.Bone>();
  const meshes: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh) {
      meshes.push(m);
      const mat = m.material as THREE.MeshStandardMaterial;
      if (/^Soldier_/.test(mat.name)) m.material = outfitMaterial(mat, team);
    }
  });
  shareSkeleton(template, meshes);
  return { root, bones, meshes, template };
}

/** Matrix taking `mesh`'s vertices into the space of `base`'s skeleton, or null if they differ. */
function skeletonOffset(base: THREE.SkinnedMesh, mesh: THREE.SkinnedMesh) {
  const a = base.skeleton, b = mesh.skeleton;
  if (a === b) return new THREE.Matrix4();
  if (a.bones.length !== b.bones.length || b.bones.some((bone, i) => bone !== a.bones[i])) return null;
  const d = _inv.copy(a.boneInverses[0]).invert().multiply(b.boneInverses[0]).clone();
  const same = b.boneInverses.every((inv, i) => {
    const e = _inv.copy(a.boneInverses[i]).invert().multiply(inv).elements;
    return e.every((v, k) => Math.abs(v - d.elements[k]) < 1e-4);
  });
  return same ? d : null;
}

/**
 * Pieces sharing a material become one skinned mesh: two draw calls per soldier instead of 24.
 * The first-person arms stay apart from the body so they can be shown on their own.
 */
function mergeParts(scene: THREE.Object3D) {
  const meshes: THREE.SkinnedMesh[] = [];
  scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o as THREE.SkinnedMesh); });
  const base = meshes[0];
  if (!base) return;
  scene.updateMatrixWorld(true);
  // Merged meshes go where the first part was; it may itself be merged away below.
  const parent = base.parent!, local = base.matrix.clone(), skeleton = base.skeleton, bindMatrix = base.bindMatrix.clone();
  const groups = new Map<string, { mesh: THREE.SkinnedMesh; offset: THREE.Matrix4 }[]>();
  for (const mesh of meshes) {
    const offset = skeletonOffset(base, mesh);
    if (!offset || Array.isArray(mesh.material) || !mesh.bindMatrix.equals(base.bindMatrix) || !mesh.matrixWorld.equals(base.matrixWorld)) continue;
    // The loader clones a material for parts with vertex colors; those copies still merge.
    const material = mesh.material as THREE.MeshStandardMaterial;
    const key = `${material.name}|${material.map?.uuid}|${/Arms/.test(mesh.name) ? "arms" : ""}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = []);
    g.push({ mesh, offset });
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Parts without vertex colors join as white, which is exactly how they rendered.
    const colored = group.find(({ mesh }) => mesh.geometry.getAttribute("color"))?.mesh;
    const colorSize = colored?.geometry.getAttribute("color").itemSize ?? 0;
    const geometries = group.map(({ mesh, offset }) => bakedGeometry(mesh, offset, colorSize));
    if (geometries.some((g) => !g)) continue;
    const geometry = mergeGeometries(geometries as THREE.BufferGeometry[]);
    if (!geometry) { console.warn(`[characters] could not merge ${group.map(({ mesh }) => mesh.name).join(", ")}`); continue; }
    const merged = new THREE.SkinnedMesh(geometry, (colored ?? group[0].mesh).material);
    merged.name = group.map(({ mesh }) => mesh.name).join("+");
    local.decompose(merged.position, merged.quaternion, merged.scale);
    parent.add(merged);
    merged.bind(skeleton, bindMatrix);
    for (const { mesh } of group) mesh.removeFromParent();
  }
}

/** A part's geometry as plain floats, positions moved into the shared skeleton's bind space. */
function bakedGeometry(mesh: THREE.SkinnedMesh, offset: THREE.Matrix4, colorSize: number) {
  const src = mesh.geometry;
  if (!src.getAttribute("position") || !src.getAttribute("normal") || Object.keys(src.morphAttributes).length) return null;
  // bind⁻¹ · offset · bind: identity bind matrices make this just the offset.
  const move = new THREE.Matrix4().copy(mesh.bindMatrix).invert().multiply(offset).multiply(mesh.bindMatrix);
  const turn = new THREE.Matrix3().getNormalMatrix(move);
  const out = new THREE.BufferGeometry();
  const v = new THREE.Vector3();
  for (const [name, a] of Object.entries(src.attributes) as [string, THREE.BufferAttribute][]) {
    if (name === "skinIndex") {
      const j = new Uint16Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) j[i * a.itemSize + k] = a.getComponent(i, k);
      out.setAttribute(name, new THREE.BufferAttribute(j, a.itemSize));
      continue;
    }
    // Dequantized: every part ends up with the same plain float layout, so they can be joined.
    const f = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) {
      for (let k = 0; k < a.itemSize; k++) f[i * a.itemSize + k] = a.getComponent(i, k);
      if (name === "position") v.fromArray(f, i * 3).applyMatrix4(move).toArray(f, i * 3);
      else if (name === "normal") v.fromArray(f, i * 3).applyMatrix3(turn).normalize().toArray(f, i * 3);
      else if (name === "tangent") v.fromArray(f, i * 4).applyMatrix3(turn).normalize().toArray(f, i * 4);
    }
    out.setAttribute(name, new THREE.BufferAttribute(f, a.itemSize));
  }
  if (colorSize && !out.getAttribute("color")) {
    out.setAttribute("color", new THREE.BufferAttribute(new Float32Array(out.getAttribute("position").count * colorSize).fill(1), colorSize));
  }
  const index = src.getIndex();
  out.setIndex(index ? Array.from({ length: index.count }, (_, i) => index.getX(i)) : null);
  return out;
}

/** Per template: for each mesh, the offset that lets it use the first mesh's skeleton (or null). */
const skeletonOffsets = new WeakMap<CharacterTemplate, (THREE.Matrix4 | null)[]>();
const _inv = new THREE.Matrix4();

/**
 * Every part of a character is skinned to the same bones, but each imported (quantized) part
 * folds its own position scale / offset into its inverse bind matrices. That offset is the same
 * for every bone, so it moves into the part's bind matrix and all parts share one skeleton:
 * bone matrices are computed and uploaded once per character instead of once per part.
 */
function shareSkeleton(template: CharacterTemplate, meshes: THREE.SkinnedMesh[]) {
  const base = meshes[0]?.skeleton;
  if (!base) return;
  let offsets = skeletonOffsets.get(template);
  if (!offsets) {
    offsets = meshes.map((m) => m.skeleton === base ? null : skeletonOffset(meshes[0], m));
    skeletonOffsets.set(template, offsets);
  }
  meshes.forEach((m, i) => {
    const d = offsets[i];
    if (!d) return;
    // Skinning is bindMatrixInverse · Σ bone · inverse · bindMatrix; keep bindMatrixInverse as is.
    m.bindMatrix.premultiply(d);
    m.skeleton = base;
  });
}
