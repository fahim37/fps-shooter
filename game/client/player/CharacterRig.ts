import * as THREE from "three";
import { instantiateCharacter, outfitMaterial, type CharacterTemplate, type CharacterInstance, type ClipName } from "../assets/characters";
import { cloneWeapon, createShell, SHELL_SEATS, WEAPON_META, WEAPON_PARTS, type WeaponTemplates } from "../assets/weapons";
import { WEAPONS, type WeaponId } from "../../shared/weapons";
import { solveTwoBone, setBoneWorldQuaternion, rotateBoneWorld } from "./ik";
import { DEFAULT_OPTICS, OPTICS, type OpticId } from "../../shared/optics";
import { createIronSights, createReflexSight } from "./ReflexSight";
import { gripPose, type GripPose, type HandPose } from "./grip";
import { copyHandling, createHandling, cutContact, swingSeconds, cycleStrokes, sampleHandling, type HandBlend, type HandKey, type Handling } from "./handling";
import type { QuickScope } from "./quickScope";
import { BladeTrail } from "./BladeTrail";
import { drawInFront } from "./inFront";
import { Recoil } from "./recoil";
import { ElbowLag, RestlessFingers, ViewMotion } from "./viewMotion";
import { VIEW_ELBOWS, VIEW_HOLD, VIEW_RUN, VIEWMODEL_FOV } from "./viewHold";
import { BODY_HAND_OFFSET, wearViewArms } from "./viewArms";
import { GAITS, Locomotion } from "./locomotion";
import { Posture } from "./posture";
import { BodyCarry } from "./bodyCarry";
import { damp } from "./spring";

export type RigMode = "fpp" | "tpp";

export interface RigState {
  /** Feet position (TPP). */
  x: number; y: number; z: number;
  yaw: number;
  pitch: number;
  /** FPP only: camera position and orientation. */
  eye?: THREE.Vector3;
  view?: THREE.Quaternion;
  /** FPP: the camera's vertical angle (degrees), so the arms can be drawn through their own lens. */
  fov?: number;
  speed: number;
  /** World yaw of the movement direction. */
  moveYaw: number;
  crouch: boolean;
  /** 0..1 through a slide out of a sprint. */
  slide?: number;
  grounded: boolean;
  alive: boolean;
  sprint: number;
  ads: number;
  /** FPP: the drawn gun's quick-scope move while raising or dropping the sights. */
  quickScope?: QuickScope;
  optic?: OpticId;
  /** -1 when not reloading, else progress 0..1. */
  reload: number;
  /** FPP view-space offsets for bob and sway. */
  bob?: THREE.Vector2;
  sway?: THREE.Vector2;
  /** FPP: steps walked so far in half turns (rad): a foot comes down at every multiple of pi. */
  stride?: number;
  /** 0..1 pull-back when facing a wall (FPP). */
  tuck?: number;
  /** 0..1 grenade throw motion. */
  throwing?: number;
  /**
   * The right hand leaves the gun to hold a grenade, `weight` of the way: the hand bone placed
   * at `offset` and turned to `turn`, both in view space, the fingers let go `open` of the way.
   * `left`, likewise, takes the support hand off the gun to pull the pin (FPP).
   */
  grenade?: HandOverride & { left?: HandOverride };
  /** Peek -1 (left) .. 1 (right). */
  lean?: number;
  /** Seconds since the last shot (the gun's kick, pump / bolt cycling) and since the gun was drawn. */
  sinceShot?: number;
  sinceDraw?: number;
  /** Blades: attacks so far (which swing plays: they alternate) and seconds since an inspect began (-1: none). */
  swing?: number;
  trick?: number;
  heavy?: boolean;
  bladeTrail?: boolean;
  sinceInspect?: number;
  /** Full-body emote to play instead of holding the gun. */
  emote?: ClipName | null;
}

/** A hand bone placed at `offset` and turned to `turn` in view space, `weight` of the way from the gun. */
export interface HandOverride { weight: number; offset: THREE.Vector3; turn: THREE.Quaternion; open: number }

const headCache = new WeakMap<CharacterTemplate, THREE.Vector3>();
/** The katana's scabbard at the right hip in third person, in the right hand: offset from the neck (body space) and turn. */
const TPP_SHEATH_AT: [number, number, number] = [0.17, -0.62, 0.04];
const TPP_SHEATH_TURN: [number, number, number] = [-0.55, Math.PI, 0];
/** Seconds a blade move that cuts into another takes to ease away from the pose on screen. */
const CUT_BLEND = 0.12;
const PROCEDURAL_BONES = ["spine_01", "spine_03", "neck_01", "clavicle_r", "upperarm_r", "lowerarm_r", "hand_r", "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l"];
/** TPP: the legs are posed over their clips too. */
const LEG_BONES = ["pelvis", "thigh_l", "calf_l", "foot_l", "thigh_r", "calf_r", "foot_r"];
const BOLT_TRAVEL = 0.065;
/** How far a revolver's hammer rolls back from its fallen position (rad). */
export const COCK_ANGLE = 0.75;
/** Height of the middle of the sniper's scope above the weapon origin (m). */
const SNIPER_SCOPE_AXIS = 0.113;
/** Height of the rifle's rail scope's lens axis above the weapon origin (m), from its lenses in weapons.glb. */
const AR_SCOPE_AXIS = 0.1667;
/** How far the revolver is pushed out from the eye when aimed (m). */
const REVOLVER_ADS_REACH = 0.58;
/** Aim point above the top of the revolver (m): the target stands on the front sight, not behind the gun. */
const REVOLVER_HOLD = 0.014;
/** Size of a reflex sight when not aiming through it. */
const SIGHT_ON_GUN = 0.62;
/** Where a free hand hangs: below, out from and ahead of its shoulder (m). */
const BELT_DROP = 0.5, BELT_OUT = 0.1, BELT_AHEAD = 0.08;
/** Where a hand fetching a magazine or shell goes: down and in toward the belt. */
const POUCH_DROP = 0.3;
const POUCH_IN = 0.08;
/** How far (rad) the trigger finger's middle joint closes as a shot breaks. */
const TRIGGER_PULL = 0.09;
/** A shot this long ago (s) or more is not one to kick for: the rig was hidden when it went off. */
const KICK_WITHIN = 0.2;
/** Aiming, the stock is in the shoulder: this share of the hip-fire shove back is left. */
const AIMED_KICK_BACK = 0.6;
const _unitX = new THREE.Vector3(1, 0, 0);
const _unitZ = new THREE.Vector3(0, 0, 1);
const _opened = [0, 0, 0, 0, 0];
// Left palm down, fingers pointing ahead and slightly toward the centre of the view.
const KNIFE_FREE_WRIST = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(0, -1, 0), new THREE.Vector3(0.5, 0, -Math.sqrt(0.75)),
  new THREE.Vector3(Math.sqrt(0.75), 0, 0.5)));
/** The middle of the left fist on the katana's handle, weapon space. */
const KATANA_FIST = new THREE.Vector3(-0.003, 0.003, 0.065);
/** The knife's pins, weapon space. */
const KNIFE_PINS = new THREE.Vector3(0, 0, -0.07);
/** Where that hand waits when it is off the handle, view space: below the middle of the screen. */
const LEFT_AWAY = new THREE.Vector3(-0.1, -0.42, -0.4);
const SHEATH_HOLD = new THREE.Matrix4().makeRotationY(Math.PI).setPosition(0, 0, -0.092);
/** Crossfade (s) into and out of an emote. */
const EMOTE_FADE = 0.25;
/**
 * FPP: how far a wrist bends off its forearm's line (rad) before the elbow gives way instead: a good
 * way toward the palm or the back of the hand, but only a little toward the little finger and less
 * toward the thumb. Bent further it stops looking like a joint (scripts/dev/wrist-check.ts).
 */
const WRIST = { bend: 0.95, ulnar: 0.56, radial: 0.36 };
/** How many times over that it may bend to keep the elbow out of the player's face. */
const MOST_GIVE = 2.25;
/** FPP: where the unseen shoulders are, in view space (m); the right one mirrors the left. */
const VIEW_SHOULDER = [-0.2, -0.34, 0.24] as const;
/** FPP: view-space offset of the hidden body from where the head would put it. */
const FPP_BODY_HIP = new THREE.Vector3(0, -0.14, -0.23);
const FPP_BODY_ADS = new THREE.Vector3(0, -0.08, -0.17);

const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _e2 = new THREE.Euler();
const _held = [0, 0, 0, 0, 0, 0];
const _s = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const _bodyLeft = new THREE.Vector3();
const _target = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _handQuat = new THREE.Quaternion();
const _twist = new THREE.Quaternion();
const _forearm = new THREE.Vector3();
const _ta = new THREE.Vector3();
const _tb = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _handTarget = new THREE.Matrix4();
const _gunAt = new THREE.Vector3();
const _gunScale = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _shoulder = new THREE.Vector3();
const _back = new THREE.Vector3();
const _view = new THREE.Vector3();
const _lens = new THREE.Matrix4();
/** TPP: the bones an arm carries while it is placed; the fingers follow once they are posed. */
const _arm: THREE.Object3D[] = [];
const NOTHING: readonly THREE.Object3D[] = [];
/** Which of GAITS are strides. */
const STRIDING = GAITS.map((name) => name === "walk" || name === "jog" || name === "sprint" || name === "crouchWalk");
/** Bodies made so far: each breathes a little out of step with the last. */
let bodies = 0;
/** Share of the wrist's roll taken by the forearm; there are no twist bones to spread it. */
const FOREARM_ROLL = 0.75;
/** Longest wrist reach, as a share of the arm, that still leaves the elbow clearly bent (~118°). */
const COMFORT_REACH = 0.855;
/** A pistol is pushed out on nearly straight arms (~155°). */
const PISTOL_REACH = 0.97;
/** How far (rad) the clavicle may swing to carry the shoulder after a far hand. */
const MAX_SHRUG = 0.5;
/** How far the eye sits behind an AR-pattern stock: its high, straight comb would fill the view from closer. */
const AR_EYE_RELIEF = 0.17;
/** Long-gun stance: chest turned right of the aim (rad) so the support shoulder leads. */
const RIFLE_STANCE = 0.28;
/** FPP: a slide cants the hip gun over (rad) and tucks it in and down (m). */
const SLIDE_CANT = 0.32;
const SLIDE_TUCK = [-0.03, -0.028] as const;
/** How far out (m, beside a point 0.75 m below the shoulder) the long-gun support elbow points. */
const SUPPORT_ELBOW_OUT = 0.5;

/** Head position in the aim pose, model space: the FPP body hangs from it behind the camera. */
function headRef(template: CharacterTemplate) {
  let head = headCache.get(template);
  if (head) return head;
  const inst = instantiateCharacter(template, 0);
  const mixer = new THREE.AnimationMixer(inst.root);
  mixer.clipAction(template.full.get("aimNeutral")!).play();
  mixer.update(0);
  inst.root.updateMatrixWorld(true);
  head = inst.bones.get("Head")!.getWorldPosition(new THREE.Vector3());
  mixer.stopAllAction();
  headCache.set(template, head);
  return head;
}

interface WeaponParts {
  mag?: THREE.Object3D;
  pump?: THREE.Object3D;
  bolt?: THREE.Object3D;
  shell?: THREE.Object3D;
  /** An optic modelled on the gun, up only when a magnified sight is chosen. */
  scope?: THREE.Object3D;
  cylinder?: THREE.Object3D;
  hammer?: THREE.Object3D;
  /** The balisong's two handles. */
  safe?: THREE.Object3D;
  bite?: THREE.Object3D;
  scabbard?: THREE.Object3D;
}

const _far = new THREE.Vector3();
const _bent = new THREE.Vector3(), _straight = new THREE.Quaternion();
/** Turns `back`, the way from the wrist to the elbow, until a hand turned `hand` is no further off it than a wrist goes, `give` times over. */
function easeWrist(back: THREE.Vector3, hand: THREE.Quaternion, give = 1) {
  // As the hand has it: +Y along the fingers, +Z toward the thumb, the palm facing along X.
  _bent.copy(back).applyQuaternion(_straight.copy(hand).invert());
  const bend = Math.atan2(_bent.x, -_bent.y), aside = Math.asin(THREE.MathUtils.clamp(_bent.z, -1, 1));
  const over = Math.hypot(bend / WRIST.bend, aside / (aside > 0 ? WRIST.radial : WRIST.ulnar)) / give;
  if (over <= 1) return;
  const b = bend / over, a = aside / over;
  back.set(Math.sin(b) * Math.cos(a), -Math.cos(b) * Math.cos(a), Math.sin(a)).applyQuaternion(hand);
}

interface OpenFinger { bone: THREE.Bone; turn: THREE.Quaternion; finger: number; joint: number }
/** How far (rad) a finger's three joints go when it is curled right into the palm. */
const CURL_ON = [0.95, 1.25, 0.7];
/**
 * The open hand: each finger's bend at its three joints and how far it fans out from the middle one
 * (rad). Even held open a hand is not flat: every finger keeps a curve, more of it toward the little one.
 */
const OPEN_HAND = [["thumb", [0, 0.12, 0.18], 0], ["index", [0.1, 0.26, 0.16], 0.17], ["middle", [0.15, 0.34, 0.2], 0.02], ["ring", [0.2, 0.42, 0.24], -0.13], ["pinky", [0.22, 0.44, 0.26], -0.3]] as const;
/** The knife's free hand, at rest: fingers drooping, each a little more than the last, the thumb loose beside them. */
const RESTING_HAND = [["index", [0.28, 0.42, 0.24]], ["middle", [0.4, 0.54, 0.3]], ["ring", [0.5, 0.6, 0.33]], ["pinky", [0.56, 0.58, 0.32]], ["thumb", [0.1, 0.2, 0.28]]] as const;

export class CharacterRig {
  /** Add this to the scene. Stays at identity: children are placed in world space. */
  readonly object = new THREE.Group();
  /** Carries the character; positioned at the feet (TPP) or behind the camera (FPP). */
  private body = new THREE.Group();
  readonly inst: CharacterInstance;
  private mixer: THREE.AnimationMixer;
  /** The leg clips, in the order of GAITS. */
  private gaits: THREE.AnimationAction[] = [];
  private aim: Record<"n" | "u" | "d", THREE.AnimationAction>;
  private death: THREE.AnimationAction;
  private emote: { name: ClipName; action: THREE.AnimationAction } | null = null;
  private head: THREE.Vector3;
  private grip: GripPose | null = null;
  private state: RigState | null = null;
  /** Finger bones in the grip's order; a body without one leaves a gap. */
  private fingers: { r: (THREE.Bone | undefined)[]; l: (THREE.Bone | undefined)[] } = { r: [], l: [] };
  private openLeft: { bone: THREE.Bone; turn: THREE.Quaternion }[] = [];
  /** Every finger joint opened flat, the fingers fanned a little apart. */
  private open: { r: OpenFinger[]; l: OpenFinger[] } = { r: [], l: [] };
  private handling = createHandling();
  /** The last pose shown and how far a cut into a new move has blended away from it (see `blendCuts`). */
  private shown = createHandling();
  private cut = { from: createHandling(), left: 0, timing: { shot: -1, inspect: -1, draw: -1, weapon: "" } };
  /** The gun's kick from shot to shot. A shot is one whenever `sinceShot` starts over. */
  private kick = new Recoil();
  private lastSinceShot = Infinity;
  /** A spent case left the gun this update: on the shot, or as a pump or bolt gun's action opens. */
  ejected = false;
  private trail?: BladeTrail;
  private between = createHandling();
  /** FPP: the arms are being drawn through their own lens (`lens`), set on `object` after each pose. */
  private lensed = false;
  private readonly lens = new THREE.Matrix4();
  /** FPP: the weight of the weapon, of each arm, and of idle fingers. */
  private motion = new ViewMotion();
  private elbows = { r: new ElbowLag(), l: new ElbowLag() };
  private restless = new RestlessFingers();
  private dt = 0;
  private gunPivot = new THREE.Object3D();
  private guns = new Map<WeaponId, THREE.Object3D>();
  private parts = new Map<WeaponId, WeaponParts>();
  private sights = new Map<WeaponId, ReturnType<typeof createReflexSight>>();
  private irons: ReturnType<typeof createIronSights> | null = null;
  private weapon: WeaponId | null = null;
  /** TPP: how the body moves, how that sits on its skeleton, and how it carries the weapon. */
  private move: Locomotion;
  private posture: Posture | null;
  private carry: BodyCarry | null;
  /** FPP: the chest turned right of the aim (rad). */
  private stance = 0;
  /** How much smaller than its bones the right hand is drawn. */
  private handScale = 1;
  private dead = false;
  private deadTime = 0;
  /** How far off the aim the hips were when it fell (rad), easing back. */
  private fall = 0;
  private animationPose: { bone: THREE.Bone; quaternion: THREE.Quaternion }[];
  /** A weapon-space point and the gun's turn, in the world (for effects). */
  gunToWorld(point: readonly [number, number, number], out: THREE.Vector3, turn?: THREE.Quaternion) {
    out.set(point[0], point[1], point[2]).applyMatrix4(this.gunPivot.matrixWorld);
    if (turn) this.gunPivot.matrixWorld.decompose(_gunAt, turn, _gunScale);
    return out;
  }

  /** TPP: the foot that came down this frame: 1 left, -1 right, 0 neither. */
  get step() { return this.move.step; }

  /** World-space muzzle position of the current weapon (for effects). */
  readonly muzzle = new THREE.Vector3();
  readonly muzzleDir = new THREE.Vector3();

  constructor(
    private template: CharacterTemplate,
    private weaponTemplates: WeaponTemplates,
    team: number,
    readonly mode: RigMode,
    /** The player's own rig, seen up close: it carries the detailed gun. */
    private near = false,
  ) {
    this.inst = instantiateCharacter(template, team);
    for (const [finger, bends] of RESTING_HAND) for (const [j, bend] of bends.entries()) {
      const bone = this.inst.bones.get(`${finger}_0${j + 1}_l`);
      if (bone) this.openLeft.push({ bone, turn: bone.quaternion.clone().multiply(_q.setFromAxisAngle(_unitX, bend)) });
    }
    for (const side of ["r", "l"] as const) OPEN_HAND.forEach(([name, bends, fan], finger) => {
      for (const [j, bend] of bends.entries()) {
        const joint = `0${j + 1}`, bone = this.inst.bones.get(`${name}_${joint}_${side}`);
        if (!bone) continue;
        const turn = bone.quaternion.clone();
        if (joint === "01" && fan) turn.multiply(_q.setFromAxisAngle(_unitZ, side === "r" ? fan : -fan));
        this.open[side].push({ bone, finger, joint: j, turn: turn.multiply(_q.setFromAxisAngle(_unitX, bend)) });
      }
    });
    this.animationPose = [...this.inst.bones.values()].filter((bone) => PROCEDURAL_BONES.includes(bone.name) || mode === "tpp" && LEG_BONES.includes(bone.name))
      .map((bone) => ({ bone, quaternion: bone.quaternion.clone() }));
    this.handScale = this.inst.bones.get("hand_r")?.scale.x ?? 1;
    this.head = headRef(template);
    this.body.add(this.inst.root);
    this.move = new Locomotion(bodies++ * 2.39 % 10);
    this.posture = mode === "tpp" ? new Posture(this.body, this.inst) : null;
    this.carry = mode === "tpp" ? new BodyCarry(this.inst.bones, this.gunPivot) : null;
    if (mode === "fpp") this.object.matrixAutoUpdate = false;
    this.object.add(this.body);
    this.object.add(this.gunPivot);
    this.mixer = new THREE.AnimationMixer(this.inst.root);

    for (const name of GAITS) {
      const a = this.mixer.clipAction(template.lower.get(name)!);
      a.play();
      a.setEffectiveWeight(name === "idle" ? 1 : 0);
      this.gaits.push(a);
    }
    const up = (n: ClipName) => {
      const a = this.mixer.clipAction(template.upper.get(n)!);
      a.play();
      return a;
    };
    this.aim = { n: up("aimNeutral"), u: up("aimUp"), d: up("aimDown") };
    this.death = this.mixer.clipAction(template.full.get("death")!);
    this.death.setLoop(THREE.LoopOnce, 1);
    this.death.clampWhenFinished = true;

    if (mode === "fpp") {
      wearViewArms(this.inst, (src) => outfitMaterial(src, team));
      drawInFront(this.inst.root);
    }
  }

  setWeapon(id: WeaponId) {
    if (this.weapon === id) return;
    this.weapon = id;
    this.trail?.reset();
    for (const g of this.guns.values()) g.visible = false;
    let g = this.guns.get(id);
    if (!g) {
      g = cloneWeapon(this.weaponTemplates, id, this.near);
      if (!WEAPONS[id].melee) {
        const sight = createReflexSight(id);
        g.add(sight.object);
        this.sights.set(id, sight);
      }
      if (id === "ar") {
        this.irons = createIronSights();
        g.add(this.irons.object);
      }
      const parts: WeaponParts = { mag: g.getObjectByName("mag"), pump: g.getObjectByName("pump"), bolt: g.getObjectByName("bolt"), cylinder: g.getObjectByName("cylinder"), hammer: g.getObjectByName("hammer"), scope: g.getObjectByName("scope"),
        safe: g.getObjectByName("safe"), bite: g.getObjectByName("bite"), scabbard: g.getObjectByName("scabbard") };
      const seat = SHELL_SEATS[id];
      if (seat) {
        parts.shell = createShell(id === "pistol");
        parts.shell.scale.setScalar(seat.scale);
        parts.shell.visible = false;
        g.add(parts.shell);
      }
      this.parts.set(id, parts);
      if (this.mode === "fpp") {
        g.traverse((o) => { (o as THREE.Mesh).castShadow = false; });
        drawInFront(g);
      }
      this.gunPivot.add(g);
      this.guns.set(id, g);
    }
    g.visible = true;
    this.kick.reset();
    this.elbows.r.reset();
    this.elbows.l.reset();
    this.grip = gripPose(id);
    const bones = (names: string[]) => names.map((n) => this.inst.bones.get(n));
    this.fingers = { r: bones(this.grip.fingers.r), l: bones(this.grip.fingers.l) };
  }

  /** Starts every eased motion and movement clip over, as on a body just made (for the rig viewer). */
  rewind() {
    this.stance = 0;
    this.move.reset();
    this.posture?.reset();
    this.carry?.reset();
    this.lastSinceShot = Infinity;
    this.kick.reset();
    this.cut.left = 0;
    this.cut.timing.weapon = "";
    this.gaits.forEach((action, i) => { action.time = 0; action.setEffectiveWeight(this.move.weights[i]); });
  }

  setVisible(v: boolean) {
    this.object.visible = v;
    if (!v) { this.trail?.reset(); this.motion.reset(); }
  }

  /** Detaches from the scene. Animation state is kept, so a rig can be re-added. Sight geometry is shared. */
  dispose() {
    this.trail?.dispose();
    this.trail = undefined;
    this.object.removeFromParent();
  }

  update(dt: number, s: RigState) {
    // AnimationMixer only writes a property when its sampled value changes. Restore the
    // animation-only pose first, or our IK / torso edits accumulate on held keyframes.
    for (const pose of this.animationPose) pose.bone.quaternion.copy(pose.quaternion);
    // Poses are worked out in plain world space; the lens goes on once they are done.
    if (this.lensed) {
      this.lensed = false;
      this.object.matrix.identity();
      this.object.matrixWorldNeedsUpdate = true;
    }
    if (!s.alive || s.emote) this.trail?.reset();
    if (!s.alive) {
      if (!this.dead) {
        this.dead = true;
        this.deadTime = 0;
        this.emote?.action.fadeOut(0.15);
        this.emote = null;
        for (const a of this.gaits) a.fadeOut(0.15);
        for (const a of Object.values(this.aim)) a.fadeOut(0.15);
        this.death.reset().setEffectiveWeight(1).fadeIn(0.1).play();
        this.fall = this.posture?.legYaw ?? 0;
      }
      this.deadTime += dt;
      this.gunPivot.visible = this.deadTime < 0.25;
      this.placeRoot(s);
      this.fall = damp(this.fall, 0, 5, dt);
      this.body.rotateY(this.fall);
      this.mixer.update(dt);
      this.captureAnimationPose();
      return;
    }
    if (this.dead) {
      this.dead = false;
      this.death.stop();
      for (const a of this.gaits) a.reset().play();
      for (const a of Object.values(this.aim)) a.reset().play();
      this.gunPivot.visible = true;
      this.move.reset();
    }

    if (this.updateEmote(s.emote ?? null)) {
      // The emote owns the whole body; the gun is put away.
      this.move.reset();
      this.mixer.update(dt);
      this.captureAnimationPose();
      this.placeRoot(s);
      return;
    }
    const sinceShot = s.sinceShot ?? -1;
    const blade = !!this.weapon && !!WEAPONS[this.weapon].melee;
    const fired = !!this.weapon && sinceShot >= 0 && sinceShot < KICK_WITHIN && sinceShot < this.lastSinceShot - 1e-4;
    if (fired && !blade) this.kick.kick(this.weapon!);
    const opens = this.weapon && this.weapon !== "pistol" ? cycleStrokes(this.weapon)?.[0] : undefined;
    this.ejected = !!this.weapon && this.weapon !== "pistol" && !blade && (opens === undefined ? fired
      : sinceShot >= opens && (this.lastSinceShot < opens || fired) && sinceShot < opens + KICK_WITHIN);
    this.lastSinceShot = sinceShot;
    this.kick.update(dt);
    if (this.posture) this.updateLocomotion(dt, s, this.posture);
    this.updateAimLayer(s);
    this.mixer.update(dt);
    this.captureAnimationPose();

    if (this.posture && this.carry) {
      if (this.weapon) this.carry.prepare(dt, this.weapon, s, this.move, this.kick, this.handling);
      this.posture.pose(dt, s, this.move, this.carry.shoulders);
    } else {
      this.placeRoot(s);
      this.object.updateMatrixWorld(true);
      // Long guns are shot bladed: the chest turns right so the support arm reaches the handguard
      // with a bent elbow, and the head turns back onto the aim.
      const stance = this.weapon && this.weapon !== "pistol" && this.weapon !== "knife" ? (this.weapon === "katana" ? RIFLE_STANCE * 0.32 : RIFLE_STANCE) : 0;
      this.stance = damp(this.stance, stance, 10, dt);
      if (this.stance > 1e-4) {
        rotateBoneWorld(this.inst.bones.get("spine_01")!, _q.setFromAxisAngle(UP, -this.stance * 0.4), true);
        rotateBoneWorld(this.inst.bones.get("spine_03")!, _q.setFromAxisAngle(UP, -this.stance * 0.6), true);
        const neck = this.inst.bones.get("neck_01");
        if (neck) rotateBoneWorld(neck, _q.setFromAxisAngle(UP, this.stance), true);
      }
    }
    this.placeGun(s, dt);
    this.state = s;
    this.solveArms();
    if (this.mode === "fpp") this.fitLens(s);
  }

  /**
   * FPP: draws the arms and weapon as VIEWMODEL_FOV would, by stretching them across the line of
   * sight. Seen from the eye that is exactly a narrower lens; from anywhere else it would look wrong.
   */
  private fitLens(s: RigState) {
    if (!s.fov || !s.eye || !s.view) return;
    const own = Math.tan(THREE.MathUtils.degToRad(s.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(VIEWMODEL_FOV) / 2);
    // A grenade is thrown from where the hand is drawn, so with one out the two must agree.
    const k = THREE.MathUtils.lerp(own, 1, Math.max(s.ads, s.grenade?.weight ?? 0));
    this.lens.compose(s.eye, s.view, _scale.set(k, k, 1)).multiply(_lens.compose(s.eye, s.view, _s).invert());
    this.object.matrix.copy(this.lens);
    this.object.matrixWorldNeedsUpdate = true;
    this.object.updateMatrixWorld(true);
    this.muzzle.applyMatrix4(this.lens);
    this.lensed = true;
  }

  /** Moves a world-space point from where the arms really are to where they are drawn (FPP), in place. */
  toDrawn(point: THREE.Vector3) {
    return this.lensed ? point.applyMatrix4(this.lens) : point;
  }

  /** Starts, switches or ends a full-body emote; true while one plays. */
  private updateEmote(name: ClipName | null) {
    const clip = name ? this.template.full.get(name) : undefined;
    const want = clip ? name : null;
    if (want === (this.emote?.name ?? null)) return !!this.emote;
    const was = this.emote;
    was?.action.fadeOut(EMOTE_FADE);
    this.emote = null;
    if (clip && want) {
      this.emote = { name: want, action: this.mixer.clipAction(clip).reset().setEffectiveWeight(1).fadeIn(EMOTE_FADE).play() };
      if (!was) for (const a of [...this.gaits, ...Object.values(this.aim)]) a.fadeOut(EMOTE_FADE);
    } else {
      for (const a of [...this.gaits, ...Object.values(this.aim)]) a.reset().play();
    }
    this.gunPivot.visible = !this.emote;
    return !!this.emote;
  }

  private captureAnimationPose() {
    for (const pose of this.animationPose) pose.quaternion.copy(pose.bone.quaternion);
  }

  private placeRoot(s: RigState) {
    if (this.mode === "fpp" && s.eye && s.view) {
      // Head at the camera, body oriented with the view (only the arms are drawn).
      _q.copy(s.view).multiply(_q2.setFromAxisAngle(UP, Math.PI));
      this.body.quaternion.copy(_q);
      _v.copy(this.head).applyQuaternion(_q);
      // The body sits forward of and below the camera so the (hidden) shoulders can reach the
      // gun and the forearms rise into view; aiming brings the shoulders up behind the sights.
      _v2.copy(FPP_BODY_HIP).lerp(FPP_BODY_ADS, s.ads).applyQuaternion(s.view);
      this.body.position.copy(s.eye).sub(_v).add(_v2);
    } else {
      this.body.position.set(s.x, s.y, s.z);
      this.body.quaternion.setFromAxisAngle(UP, s.yaw + Math.PI);
    }
  }

  private updateLocomotion(dt: number, s: RigState, posture: Posture) {
    const move = this.move;
    move.update(dt, s, posture.footing.yaw);
    for (let i = 0; i < GAITS.length; i++) {
      const a = this.gaits[i];
      a.setEffectiveWeight(move.weights[i]);
      // The moving clips share one stride, so that they can be mixed: it is kept here, not by the mixer.
      if (STRIDING[i]) { a.timeScale = 0; a.time = move.phase * a.getClip().duration; }
    }
  }

  private updateAimLayer(s: RigState) {
    // Pitch blends between the aim-down / neutral / aim-up poses.
    // First-person arms already inherit the full camera pitch.
    const p = this.mode === "fpp" ? 0 : THREE.MathUtils.clamp(s.pitch / 1.1, -1, 1);
    const up = Math.max(0, p), down = Math.max(0, -p);
    this.aim.u.setEffectiveWeight(up);
    this.aim.d.setEffectiveWeight(down);
    this.aim.n.setEffectiveWeight(1 - up - down);
  }

  private placeGun(s: RigState, dt: number) {
    const w = this.weapon;
    if (!w) return;
    const meta = WEAPON_META[w];
    // Held in one hand, as the revolver is: the knife too.
    const pistol = w === "pistol" || w === "knife";
    const sight = this.sights.get(w);
    const optic = s.optic ?? DEFAULT_OPTICS[w];
    const reflex = optic === "red-dot" && !!sight;
    if (sight) {
      sight.object.visible = reflex;
      // Compact on the gun; only the aiming player needs the full window, as the sight comes up to the eye.
      sight.object.scale.setScalar(this.mode === "fpp" ? THREE.MathUtils.lerp(SIGHT_ON_GUN, 1, THREE.MathUtils.smoothstep(s.ads, 0.3, 1)) : SIGHT_ON_GUN);
    }
    const irons = w === "ar" ? this.irons : null;
    if (irons) irons.object.visible = optic === "iron";
    const scope = this.parts.get(w)?.scope;
    const scoped = !!scope && OPTICS[optic].zoom > 1;
    if (scope) scope.visible = scoped;
    const h = sampleHandling(w, s.reload, s.sinceShot ?? -1, s.sinceDraw ?? -1, this.handling, s);
    this.blendCuts(h, s, dt);
    const [hx, hy, hz, hPitch, hYaw, hRoll] = h.gun;
    // A reload is held up in view even on the run: the sprint pose would carry it off the screen.
    const reloading = THREE.MathUtils.smoothstep(s.reload, 0, 0.1) * (1 - THREE.MathUtils.smoothstep(s.reload, 0.9, 1));
    const slide = (s.slide ?? 0) * (1 - s.ads) * (1 - reloading);

    if (this.mode === "fpp" && s.eye && s.view) {
      // View-space placement: hip at the lower right, ADS lines the sights up with the eye.
      // Eye just above the top of the receiver / rear sight.
      const sightY = reflex && sight ? sight.height : scoped ? AR_SCOPE_AXIS : irons ? irons.height : pistol ? meta.max[1] + REVOLVER_HOLD : w === "sniper" ? SNIPER_SCOPE_AXIS : meta.max[1] + 0.004;
      const one = w === "knife" ? 1 : w === "katana" ? 0.5 : w === "pistol" ? 0.45 : 0;
      this.motion.update(dt, { view: s.view, yaw: s.yaw, speed: s.speed * (1 - (s.slide ?? 0)), moveYaw: s.moveYaw, grounded: s.grounded, stride: s.stride ?? 0, sprint: s.sprint * (1 - reloading), crouch: s.crouch, ads: s.ads, swing: one });
      this.dt = dt;
      const { place, turn } = this.motion;
      // From the hip to the running carry and back, as the run is broken into and out of.
      const run = this.motion.run * (1 - s.ads), from = VIEW_HOLD[w], to = VIEW_RUN[w];
      const hold = _held;
      for (let i = 0; i < 6; i++) hold[i] = from[i] + (to[i] - from[i]) * run;
      const hip = _v.set(hold[0], hold[1], hold[2]);
      // Keep the stock end just in front of the eye; the pistol is held out at arm's length, small enough
      // on screen not to hide a target.
      const ads = _v2.set(0, -sightY, pistol ? -REVOLVER_ADS_REACH : -(meta.max[2] + (w === "ar" || w === "smg" ? AR_EYE_RELIEF : 0.07)));
      const qs = s.quickScope;
      const kick = this.kick, kickTurn = kick.aimed(s.ads), kickBack = 1 - (1 - AIMED_KICK_BACK) * s.ads;
      hip.lerp(ads, qs ? qs.lift : s.ads);
      const held = 1 - s.ads;
      // With the sights up the plain bob is left, which the sight overlay moves by too.
      hip.x += (s.sway?.x ?? 0) + (s.bob?.x ?? 0) * s.ads + place.x + hx + slide * SLIDE_TUCK[0];
      // Close to a wall the weapon is only drawn in a little: it is never cut off by it (inFront.ts).
      hip.y += (s.sway?.y ?? 0) - (s.tuck ?? 0) * 0.02 + (s.bob?.y ?? 0) * s.ads + place.y + hy - (s.throwing ?? 0) * 0.75 - (qs?.dip ?? 0) + slide * SLIDE_TUCK[1] + kick.up * kickBack;
      hip.z += place.z + kick.back * kickBack + (s.tuck ?? 0) * 0.045 + hz;
      _e.set(
        hold[3] * held + kick.pitch * kickTurn - (s.tuck ?? 0) * 0.26,
        hold[4] * held + (qs?.yaw ?? 0) + kick.yaw * kickTurn,
        hold[5] * held - (qs?.roll ?? 0) + slide * SLIDE_CANT + kick.roll * kickTurn,
        "YXZ",
      );
      // The arms' own turning comes first and the clip's in front of it, whichever way that has the weapon.
      _q.copy(s.view).multiply(_q2.setFromEuler(_e2.set(turn.x, turn.y, turn.z, "YXZ")));
      if (WEAPONS[w].melee) _q.multiply(_q2.setFromEuler(_e)).multiply(_q2.setFromEuler(_e2.set(hPitch, hYaw, hRoll, "YXZ")));
      else _q.multiply(_q2.setFromEuler(_e.set(_e.x + hPitch, _e.y + hYaw, _e.z + hRoll, "YXZ")));
      this.gunPivot.position.copy(s.eye).add(hip.applyQuaternion(s.view));
      this.gunPivot.quaternion.copy(_q);
    } else if (this.carry && this.grip) {
      this.carry.place(w, s, this.move, this.posture!.legYaw, this.kick, h, this.grip);
      this.gunPivot.visible = !this.carry.away;
    }
    this.placeParts(s);
    this.gunPivot.updateMatrixWorld(true);
    const weaponWorld = this.guns.get(w)!.matrixWorld;
    this.muzzle.set(...meta.muzzle).applyMatrix4(weaponWorld);
    const age = s.sinceShot ?? -1;
    const contact = WEAPONS[w].melee && s.bladeTrail && age >= 0 ? cutContact(w, s.swing ?? 0, !!s.heavy) * swingSeconds(w, !!s.heavy, s.swing ?? 0) : -1;
    if (contact >= 0 && age > contact - 0.09 && age < contact + 0.13) {
      if (!this.trail) {
        this.trail = new BladeTrail(this.object);
        if (this.mode === "fpp") drawInFront(this.object);
      }
      const from = VIEW_HOLD[w];
      this.trail.update(this.gunPivot.position, this.muzzle, age, this.mode === "fpp" ? s : undefined, (at, base, tip) => {
        // The clip itself says where the blade was between two frames.
        const [x, y, z, pitch, yaw, roll] = sampleHandling(w, -1, at, -1, this.between, s).gun;
        base.set(from[0] + x, from[1] + y, from[2] + z);
        tip.set(...meta.muzzle).applyQuaternion(_q.setFromEuler(_e.set(pitch, yaw, roll, "YXZ"))).add(base);
      });
    } else this.trail?.reset();
    this.muzzleDir.set(0, 0, -1).transformDirection(weaponWorld);
  }

  /**
   * A move that cuts into another (an attack during an inspect or a flourish, a new inspect) starts
   * from the pose on screen and eases into its own over CUT_BLEND seconds instead of jumping.
   * Angles take the short way round, so a cut mid-spin does not unwind whole turns.
   */
  private blendCuts(h: Handling, s: RigState, dt: number) {
    const t = this.cut.timing;
    // Guns restart their clips from rest on every shot; only blades cut moves short.
    if (!this.weapon || !WEAPONS[this.weapon].melee) { t.weapon = ""; this.cut.left = 0; return; }
    const shot = s.sinceShot ?? -1, inspect = s.sinceInspect ?? -1, draw = s.sinceDraw ?? -1;
    const restarted = (now: number, before: number) => now >= 0 && (before < 0 || now < before);
    const sameWeapon = t.weapon === this.weapon;
    if (sameWeapon && (restarted(shot, t.shot) || restarted(inspect, t.inspect) || restarted(draw, t.draw))) {
      copyHandling(this.shown, this.cut.from);
      this.cut.left = CUT_BLEND;
    }
    t.shot = shot; t.inspect = inspect; t.draw = draw; t.weapon = this.weapon ?? "";
    if (this.cut.left > 0) {
      this.cut.left = Math.max(0, this.cut.left - dt);
      const k = 1 - THREE.MathUtils.smoothstep(this.cut.left, 0, CUT_BLEND);
      const from = this.cut.from;
      for (let i = 0; i < 3; i++) h.gun[i] += (from.gun[i] - h.gun[i]) * (1 - k);
      _qa.setFromEuler(_e.set(from.gun[3], from.gun[4], from.gun[5], "YXZ"));
      _qa.slerp(_qb.setFromEuler(_e.set(h.gun[3], h.gun[4], h.gun[5], "YXZ")), k);
      _e.setFromQuaternion(_qa, "YXZ");
      h.gun[3] = _e.x; h.gun[4] = _e.y; h.gun[5] = _e.z;
      // Whole turns look the same: only what is left over is unwound.
      const over = (a: number, b: number) => b + ((((a - b) % 360) + 540) % 360) - 180;
      h.spin += (over(from.spin, h.spin) - h.spin) * (1 - k);
      h.twirl += (over(from.twirl, h.twirl) - h.twirl) * (1 - k);
      h.away += (from.away - h.away) * (1 - k);
      h.loose += (from.loose - h.loose) * (1 - k);
      h.rests += (from.rests - h.rests) * (1 - k);
      h.along += (from.along - h.along) * (1 - k);
      h.brace += (from.brace - h.brace) * (1 - k);
      if (h.loose > 0 && from.loose > 0) h.handTurn.slerp(from.handTurn, 1 - k);
      for (let i = 0; i < 5; i++) {
        h.fingers[i] += (from.fingers[i] - h.fingers[i]) * (1 - k);
        h.leftFingers[i] += (from.leftFingers[i] - h.leftFingers[i]) * (1 - k);
      }
      h.safe += (from.safe - h.safe) * (1 - k);
      h.bite += (from.bite - h.bite) * (1 - k);
      h.sheathPull += (from.sheathPull - h.sheathPull) * (1 - k);
      h.sheathPark += (from.sheathPark - h.sheathPark) * (1 - k);
    }
    copyHandling(h, this.shown);
  }

  /** Seats the moving parts on the gun; held ones are moved with the hand after the IK. */
  private placeParts(s: RigState) {
    const w = this.weapon!;
    const parts = this.parts.get(w)!;
    const spec = WEAPON_PARTS[w];
    const h = this.handling;
    if (parts.scabbard) {
      const sheath = parts.scabbard;
      // It follows the blade's own curve as it is drawn off, or the point would come out through its back.
      const d = Math.min(h.sheathPull, 0.75);
      sheath.position.set(-0.008 * d, (0.106 * d - 0.052) * d, WEAPON_META.katana.guard! - h.sheathPull);
      sheath.quaternion.setFromAxisAngle(_unitX, 0.213 * d);
      const park = h.sheathPark;
      if (park > 0) {
        // The right hand keeps the scabbard low at the hip while the left carries the blade.
        const view = this.mode === "fpp" && s.view ? s.view : _q2.setFromAxisAngle(UP, s.yaw);
        const origin = this.mode === "fpp" && s.eye ? s.eye : _tb.setFromMatrixPosition(this.inst.bones.get("neck_01")!.matrixWorld);
        const inverse = _qa.copy(this.gunPivot.quaternion).invert();
        // In first person it waits low on the right, out of view; seen from outside it is worn at the
        // left hip, the tip down and back.
        const fpp = this.mode === "fpp" && !!s.eye;
        (fpp ? _ta.set(0.26, -0.31, -0.24) : _ta.set(...TPP_SHEATH_AT)).applyQuaternion(view).add(origin).sub(this.gunPivot.position).applyQuaternion(inverse);
        sheath.position.lerp(_ta, park);
        _qb.setFromEuler(fpp ? _e.set(-0.46, -1.35, -2.5, "YXZ") : _e.set(...TPP_SHEATH_TURN, "YXZ")).premultiply(view).premultiply(inverse);
        sheath.quaternion.slerp(_qb, park);
      }
    }
    if (parts.mag && spec?.mag) {
      parts.mag.visible = h.magVisible;
      parts.mag.quaternion.identity();
      parts.mag.position.set(...spec.mag.pivot).addScaledVector(_v.set(...spec.mag.axis), h.mag);
    }
    if (parts.pump && spec?.pump) parts.pump.position.set(...spec.pump.pivot).addScaledVector(_v.set(...spec.pump.axis), h.pump);
    if (parts.bolt && spec?.bolt) {
      parts.bolt.position.set(...spec.bolt.pivot).addScaledVector(_v.set(...spec.bolt.axis), h.boltPull * BOLT_TRAVEL + h.charge);
    }
    if (parts.cylinder) parts.cylinder.rotation.z = -h.cylinder * Math.PI / 3;
    if (parts.hammer) parts.hammer.rotation.x = (1 - h.hammer) * COCK_ANGLE;
    // Balisong handles turn about their pins, from open in the hand toward folded shut.
    for (const name of ["safe", "bite"] as const) {
      const part = parts[name], hinge = spec?.[name];
      if (part && hinge) part.quaternion.setFromAxisAngle(_v.set(...hinge.axis), h[name] * (hinge.closed ?? 0));
    }
    if (w === "knife") {
      const knife = this.guns.get(w)!;
      // Folding the handle in the hand turns the blade about the pins while that handle stays put. The
      // whole knife then spins about the same pins in the fingers.
      const name = h.held > 0.5 ? "safe" : "bite", held = spec![name]!;
      const pin = _ta.copy(KNIFE_PINS);
      _qb.setFromAxisAngle(_v.set(...held.axis), -h[name] * held.closed!);
      knife.quaternion.setFromAxisAngle(_unitX, THREE.MathUtils.degToRad(h.spin)).multiply(_qb);
      knife.position.copy(pin).applyQuaternion(knife.quaternion).negate().add(pin);
    }
    if (parts.shell) {
      parts.shell.visible = h.shellHeld;
      parts.shell.quaternion.identity();
      const seat = SHELL_SEATS[w]!;
      parts.shell.position.set(...seat.port).addScaledVector(_v.set(...seat.axis), -h.shell);
    }
  }

  private solveArms() {
    const w = this.weapon;
    const grip = this.grip;
    if (!w || !grip) return;
    const b = (n: string) => this.inst.bones.get(n)!;
    const h = this.handling;
    // The way the arms face, which on a body running sideways is not the way its hips do.
    const bodyLeft = this.carry ? _bodyLeft.copy(this.carry.right).negate() : _bodyLeft.set(1, 0, 0).applyQuaternion(this.body.quaternion); // model +X is the character's left
    const comfort = w === "pistol" ? PISTOL_REACH : COMFORT_REACH;
    const right = () => this.grenadeHand(this.handTarget(h.right, grip.right, bodyLeft), this.state?.grenade);
    // Seen from outside the left hand keeps hold of the weapon: pulling the pin is a thing of the close view.
    const left = () => this.grenadeHand(this.handTarget(h.left, grip.left, bodyLeft), this.mode === "fpp" ? this.state?.grenade?.left : undefined);
    if (this.mode === "fpp" && this.state?.eye && this.state.view) {
      const target = right();
      // The knife's hand on its own: its fingers are set first, then the pins are put where they rest in it.
      if (w === "knife" && h.loose > 0) {
        this.poseFingers(this.fingers.r, h.right, grip.right);
        this.openFingers(this.open.r, h.fingers);
        this.looseHand(target, h);
      }
      this.placeViewHand("r", target);
      this.placeViewHand("l", left());
    } else {
      const carry = this.carry!;
      _pole.setFromMatrixPosition(b("upperarm_r").matrixWorld).addScaledVector(bodyLeft, -0.18).addScaledVector(DOWN, 0.75).lerp(carry.elbowR, carry.rightSwings);
      this.placeHand("r", right(), _pole, comfort);
      // The support elbow hangs down and a little out, so the forearm meets the handguard on a
      // diagonal and the wrist turns under it instead of continuing the forearm's line.
      _pole.setFromMatrixPosition(b("upperarm_l").matrixWorld)
        .addScaledVector(bodyLeft, SUPPORT_ELBOW_OUT).addScaledVector(DOWN, 0.75);
      const target = left();
      // A hand free of the weapon works with the stride; one half way there is between the two.
      const letGo = carry.letGo * (h.left.a.belt || h.left.b.belt ? (h.left.a.belt ? 1 - h.left.k : 0) + (h.left.b.belt ? h.left.k : 0) : w === "katana" ? 1 : 0);
      if (letGo > 1e-3) {
        _pole.lerp(carry.elbowL, letGo);
        target.decompose(_ta, _qa, _scale);
        carry.free.decompose(_tb, _qb, _scale);
        target.compose(_ta.lerp(_tb, letGo), _qa.slerp(_qb, letGo), _s);
      }
      this.placeHand("l", target, _pole, comfort);
    }

    // Fingers are written absolutely each frame, so held clips cannot accumulate them.
    this.poseFingers(this.fingers.r, h.right, grip.right);
    if (WEAPONS[w].melee) this.openFingers(this.open.r, h.fingers);
    if (this.mode === "fpp") {
      const s = this.state!, since = s.sinceShot ?? -1, drawn = s.sinceDraw ?? 99;
      this.restless.update(this.dt, s.reload >= 0 || s.ads > 0.05 || (since >= 0 && since < 1.5) || (drawn >= 0 && drawn < 1.5) || (s.sinceInspect ?? -1) >= 0 || !!s.grenade || s.sprint > 0.5);
      this.openFingers(this.open.r, this.restless.right);
    }
    // The trigger finger squeezes as each shot breaks, and lets off after it.
    if (this.kick.trigger > 1e-3 && h.right.a.pose === "grip" && (h.right.k === 0 || h.right.b.pose === "grip")) {
      this.inst.bones.get("index_02_r")?.quaternion.multiply(_q.setFromAxisAngle(_unitX, this.kick.trigger * TRIGGER_PULL));
    }
    const nade = this.state?.grenade;
    if (nade) this.holdGrenade("r", nade, gripPose("grenade").right.grip);
    this.poseFingers(this.fingers.l, h.left, grip.left);
    if (w === "katana") this.openFingers(this.open.l, h.leftFingers);
    if (this.mode === "fpp" && w !== "knife") this.openFingers(this.open.l, this.restless.left);
    if (w === "knife") {
      for (const pose of this.openLeft) pose.bone.quaternion.copy(pose.turn);
    }
    if (nade?.left && this.mode === "fpp") this.holdGrenade("l", nade.left, gripPose("grenade").left.support);
    b("hand_r").updateMatrixWorld(true);
    b("hand_l").updateMatrixWorld(true);

    const parts = this.parts.get(w)!;
    if (h.magHeld && parts.mag && grip.left.mag) this.holdInLeftHand(parts.mag, grip.left.mag);
    if (h.shellHeld && parts.shell && grip.left.shell) this.holdInLeftHand(parts.shell, grip.left.shell);
  }

  /** A hand's target moved off the gun for the grenade, as far as `g` says: the same place in either view, as the throw leaves from it. */
  private grenadeHand(target: THREE.Matrix4, g: HandOverride | undefined) {
    const s = this.state;
    if (!g || g.weight <= 1e-3 || !s?.eye || !s.view) return target;
    target.decompose(_ta, _qa, _scale);
    _tb.copy(g.offset).applyQuaternion(s.view).add(s.eye);
    _qb.copy(s.view).multiply(g.turn);
    _ta.lerp(_tb, g.weight);
    _qa.slerp(_qb, g.weight);
    return target.compose(_ta, _qa, _s);
  }

  /** Blended world transform for a hand moving between two grip poses. */
  private handTarget<P extends string>(blend: HandBlend<P>, poses: Partial<Record<P, HandPose>>, bodyLeft: THREE.Vector3) {
    this.keyTransform(blend.a, poses, bodyLeft, _ta, _qa);
    if (blend.k > 0 && blend.b !== blend.a) {
      this.keyTransform(blend.b, poses, bodyLeft, _tb, _qb);
      _ta.lerp(_tb, blend.k);
      _qa.slerp(_qb, blend.k);
    }
    return _handTarget.compose(_ta, _qa, _s);
  }

  private keyTransform<P extends string>(key: HandKey<P>, poses: Partial<Record<P, HandPose>>, bodyLeft: THREE.Vector3, pos: THREE.Vector3, quat: THREE.Quaternion) {
    const pose = poses[key.pose]!;
    _m.copy(this.gunPivot.matrixWorld);
    if (this.weapon === "katana") {
      const sheath = this.parts.get("katana")?.scabbard;
      if (key.sheath && sheath) _m.multiply(sheath.matrix).multiply(SHEATH_HOLD);
      else if (this.handling.twirl) {
        // The sword spins on ahead of the hand, about the line of sight through the fist.
        _v.copy(KATANA_FIST).applyMatrix4(this.gunPivot.matrixWorld);
        this.lineOfSight(_v2);
        _m2.makeRotationAxis(_v2, THREE.MathUtils.degToRad(this.handling.twirl));
        _m2.setPosition(_v2.copy(_v).applyMatrix4(_m2).negate().add(_v));
        _m.premultiply(_m2);
      }
      if (key.pose === "support") _m.multiply(_m2.makeTranslation(0, -0.007, -0.095));
    }
    const frame = this.frameObject(pose.frame);
    if (frame) _m.multiply(frame.matrix);
    if (key.pull || key.clear || key.drop) _m.multiply(_m2.makeTranslation(-(key.clear ?? 0), -(key.drop ?? 0), key.pull ?? 0));
    _m.multiply(pose.matrix);
    _m.decompose(pos, quat, _scale);
    if (this.weapon === "katana" && key.pose === "support" && this.handling.away > 0 && this.state?.view && this.state.eye) {
      // The left hand comes to the handle, or leaves it, over the top and from below the view.
      const k = this.handling.away;
      pos.lerp(_v.copy(LEFT_AWAY).applyQuaternion(this.state.view).add(this.state.eye), k);
      pos.add(_v.set(0, 0.34 * k * (1 - k), 0).applyQuaternion(this.state.view));
    }
    // In first person the knife's free hand stays in view; seen from outside it hangs at the hip like the pistol's.
    if (key.belt && this.weapon === "knife" && this.state && this.mode === "fpp") {
      const s = this.state, away = this.handling.away;
      const view = s.view ?? _q2.setFromAxisAngle(UP, s.yaw), origin = s.eye ?? _v.setFromMatrixPosition(this.inst.bones.get("neck_01")!.matrixWorld);
      // It hangs loose at the lower left, and drops out of the way of the longer moves.
      const swing = this.motion.left;
      pos.set(-0.225 - away * 0.12 + swing.x, -0.138 - away * 0.26 + swing.y, -0.43 + swing.z)
        .applyQuaternion(view).add(origin);
      if (this.handling.brace > 0) {
        // Laid over the right wrist, to steady it.
        const wrist = _v.setFromMatrixPosition(this.inst.bones.get("hand_r")!.matrixWorld);
        pos.lerp(wrist.add(_v2.set(-0.062, 0.03, 0.035).applyQuaternion(view)), this.handling.brace);
      }
      quat.copy(view).multiply(KNIFE_FREE_WRIST);
    } else if (key.belt) {
      const fwd = _v.set(0, 0, -1).applyQuaternion(this.gunPivot.quaternion);
      fwd.setY(0).normalize();
      pos.setFromMatrixPosition(this.inst.bones.get("upperarm_l")!.matrixWorld).addScaledVector(DOWN, BELT_DROP).addScaledVector(bodyLeft, BELT_OUT).addScaledVector(fwd, BELT_AHEAD);
      quat.setFromRotationMatrix(_m2.lookAt(_v2.set(0, 0, 0), DOWN, fwd));
    }
    if (key.pouch) {
      // Down to the belt and in toward the body, whichever way the gun is pointing.
      const fwd = _v.set(0, 0, -1).applyQuaternion(this.gunPivot.quaternion).setY(0).normalize();
      pos.addScaledVector(DOWN, POUCH_DROP * key.pouch).addScaledVector(fwd, -POUCH_IN * key.pouch).addScaledVector(bodyLeft, 0.05 * key.pouch);
    }
  }

  /** The way the player looks, or on a body seen from outside, faces. */
  private lineOfSight(out: THREE.Vector3) {
    const s = this.state!;
    if (this.mode === "fpp" && s.view) return out.set(0, 0, -1).applyQuaternion(s.view);
    return out.set(-Math.sin(s.yaw), 0, -Math.cos(s.yaw));
  }

  private frameObject(frame: HandPose["frame"]) {
    if (frame === "gun") return null;
    const o = this.parts.get(this.weapon!)![frame]!;
    o.updateMatrix();
    return o;
  }

  /**
   * Turns the right hand its own way with the knife's pins resting in it, `h.loose` of the way from
   * the hold it is clasped in.
   */
  private looseHand(target: THREE.Matrix4, h: Handling) {
    const hand = this.inst.bones.get("hand_r")!;
    hand.updateMatrixWorld(true);
    // Joints as the hand bone sees them, at the size it is drawn.
    const at = (name: string, out: THREE.Vector3) => hand.worldToLocal(out.setFromMatrixPosition(this.inst.bones.get(name)!.matrixWorld)).multiplyScalar(this.handScale);
    const tip = at("index_03_r", _ta).lerp(at("index_04_leaf_r", _tb), 0.55);
    const pads = tip.add(at("thumb_03_r", _tb).lerp(at("thumb_04_leaf_r", _v), 0.55)).multiplyScalar(0.5);
    const rest = _v2.copy(pads);
    // Across the fingers: over the index's middle joint on the palm's side. On its edge: along the thumb's side of it.
    const across = at("index_01_r", _tb).lerp(at("index_02_r", _v), 0.72).lerp(at("middle_02_r", _v), 0.26).add(_v.set(-0.019, 0, 0.003));
    if (h.rests <= 1) rest.lerp(across, h.rests);
    else rest.copy(across).lerp(at("index_03_r", _tb).add(_v.set(-0.004, -0.004, 0.014)), h.rests - 1);
    // Seen from outside the knife is held out before the chest: the hand turns with the body there.
    const s = this.state!;
    if (this.mode === "fpp" && s.view) _qa.copy(s.view);
    else _qa.setFromAxisAngle(UP, s.yaw + (this.posture?.legYaw ?? 0) * this.move.sprint);
    _qa.multiply(h.handTurn);
    // Held by the end of a handle, that end is what rests in the hand: it goes round with the knife.
    const spun = THREE.MathUtils.degToRad(h.spin);
    const pins = _tb.copy(KNIFE_PINS).add(_v.set(0, -Math.sin(spun) * h.along, Math.cos(spun) * h.along)).applyMatrix4(this.gunPivot.matrixWorld);
    pins.sub(rest.applyQuaternion(_qa));
    target.decompose(_ta, _qb, _scale);
    target.compose(_ta.lerp(pins, h.loose), _qb.slerp(_qa, h.loose), _s);
  }

  /** Closes a hand on the grenade, or on the ring of its pin, instead of on the weapon. */
  private holdGrenade(side: "r" | "l", hand: HandOverride, pose: HandPose) {
    if (hand.weight <= 1e-3) return;
    const bones = this.fingers[side];
    for (let i = 0; i < bones.length; i++) bones[i]?.quaternion.slerp(pose.fingers[i], hand.weight);
    this.openFingers(this.open[side], _opened.fill(hand.open * hand.weight));
  }

  /** Lifts fingers out of the hold they are in, each `amounts` of the way to the flat, spread hand. */
  private openFingers(open: OpenFinger[], amounts: number[]) {
    for (const f of open) {
      const amount = amounts[f.finger];
      if (amount > 0) f.bone.quaternion.slerp(f.turn, amount);
      else if (amount < 0) f.bone.quaternion.multiply(_q.setFromAxisAngle(_unitX, -amount * CURL_ON[f.joint]));
    }
  }

  private poseFingers<P extends string>(bones: (THREE.Bone | undefined)[], blend: HandBlend<P>, poses: Partial<Record<P, HandPose>>) {
    const a = poses[blend.a.pose]!.fingers, b = poses[blend.b.pose]!.fingers;
    for (let i = 0; i < bones.length; i++) if (a[i] && b[i]) bones[i]?.quaternion.slerpQuaternions(a[i], b[i], blend.k);
  }

  /** Moves a gun part so it sits in the left hand as it did when the hand closed on it. */
  private holdInLeftHand(part: THREE.Object3D, pose: HandPose) {
    _m.copy(this.gunPivot.matrixWorld).invert()
      .multiply(this.inst.bones.get("hand_l")!.matrixWorld)
      .multiply(_m2.copy(pose.matrix).invert());
    _m.decompose(part.position, part.quaternion, _scale);
  }

  /** Two-bone IK to a hand transform, rolling the forearm with the wrist so the skin doesn't pinch. */
  private placeHand(side: "r" | "l", target: THREE.Matrix4, pole: THREE.Vector3, comfort: number) {
    const upper = this.inst.bones.get(`upperarm_${side}`)!;
    const lower = this.inst.bones.get(`lowerarm_${side}`)!;
    const hand = this.inst.bones.get(`hand_${side}`)!;
    _target.setFromMatrixPosition(target);
    _handQuat.setFromRotationMatrix(_m2.extractRotation(target));
    // Grips are solved with the slimmer first-person hands: this body's palm goes to the same place.
    const [ox, oy, oz] = BODY_HAND_OFFSET;
    _target.add(_v.set(side === "r" ? ox : -ox, oy, oz).applyQuaternion(_handQuat));
    const clavicle = this.inst.bones.get(`clavicle_${side}`);
    if (clavicle) this.reachShoulder(clavicle, upper, lower, hand, _target, comfort);
    solveTwoBone(upper, lower, hand, _target, pole, 1, true, true);
    this.turnHand(lower, hand, NOTHING);
  }

  /** Turns the hand to `_handQuat`, the forearm rolling with it. */
  private turnHand(lower: THREE.Bone, hand: THREE.Bone, carried?: readonly THREE.Object3D[]) {
    _forearm.subVectors(_v.setFromMatrixPosition(hand.matrixWorld), _v2.setFromMatrixPosition(lower.matrixWorld)).normalize();
    // Twist of the wanted wrist rotation about the forearm, relative to where it is now.
    if (carried) hand.matrixWorld.decompose(_v, _q, _scale);
    else hand.getWorldQuaternion(_q);
    _q.invert().premultiply(_handQuat);
    const d = _forearm.dot(_v.set(_q.x, _q.y, _q.z));
    _twist.set(_forearm.x * d, _forearm.y * d, _forearm.z * d, _q.w);
    if (_twist.lengthSq() > 1e-10) {
      _twist.normalize();
      if (_twist.w < 0) _twist.set(-_twist.x, -_twist.y, -_twist.z, -_twist.w);
      rotateBoneWorld(lower, _q.identity().slerp(_twist, FOREARM_ROLL), true, carried);
    }
    setBoneWorldQuaternion(hand, _handQuat, true, carried);
  }

  /** FPP: whether an elbow at this point is well inside the picture, not at its lower edge or its sides. */
  private inTheWay(point: THREE.Vector3) {
    const p = _view.copy(point).sub(this.state!.eye!).applyQuaternion(_q.copy(this.state!.view!).invert());
    const half = Math.tan(THREE.MathUtils.degToRad(VIEWMODEL_FOV) / 2) * Math.max(0.05, -p.z);
    return p.z < 0.12 && p.y > -0.6 * half - 0.03 && Math.abs(p.x) < half * 1.35 + 0.03;
  }

  /**
   * FPP: puts a hand on its target and builds the arm back from it. The forearm runs from the wrist
   * toward its elbow point off the screen, but never bends the wrist past WRIST; the upper arm
   * then goes on to the shoulder. Nobody sees where that is, so it moves to wherever the elbow needs it.
   */
  private placeViewHand(side: "r" | "l", target: THREE.Matrix4) {
    const { eye, view } = this.state!;
    const upper = this.inst.bones.get(`upperarm_${side}`)!;
    const lower = this.inst.bones.get(`lowerarm_${side}`)!;
    const hand = this.inst.bones.get(`hand_${side}`)!;
    _handQuat.setFromRotationMatrix(_m2.extractRotation(target));
    _target.setFromMatrixPosition(target);
    const a = _ta.setFromMatrixPosition(upper.matrixWorld), e = _tb.setFromMatrixPosition(lower.matrixWorld);
    const upperLength = a.distanceTo(e), foreLength = e.distanceTo(_v.setFromMatrixPosition(hand.matrixWorld));
    const w = this.weapon!;
    const points = VIEW_ELBOWS[w === "pistol" || w === "knife" || w === "katana" ? w : "gun"];
    _back.set(...points[side]);
    const nade = this.state!.grenade;
    if (nade) _back.lerp(_v.set(...VIEW_ELBOWS.grenade[side]), nade.weight);
    _back.applyQuaternion(view!).add(eye!).sub(_target).normalize();
    // The elbow gives way to a wrist bent further than one goes, whichever way that is. In the
    // middle of the wildest cuts that would put it in the player's face: there the wrist gives instead.
    _far.copy(_back);
    let give = 1;
    for (; give <= MOST_GIVE; give += 0.25) {
      easeWrist(_back.copy(_far), _handQuat, give);
      _elbow.copy(_target).addScaledVector(_back, foreLength);
      if (!this.inTheWay(_elbow)) break;
    }
    // The arm has weight: the wrist leads it.
    const still = _q.copy(view!).invert();
    _view.copy(_target).sub(eye!).applyQuaternion(still);
    _elbow.sub(eye!).applyQuaternion(still);
    this.elbows[side].follow(_elbow, _view, this.dt);
    _elbow.applyQuaternion(view!).add(eye!);
    // Trailing, it still cannot bend the wrist further than it goes.
    easeWrist(_back.subVectors(_elbow, _target).normalize(), _handQuat, Math.min(give, MOST_GIVE) + 0.1);
    _elbow.copy(_target).addScaledVector(_back, foreLength);
    _shoulder.set(side === "l" ? VIEW_SHOULDER[0] : -VIEW_SHOULDER[0], VIEW_SHOULDER[1], VIEW_SHOULDER[2]).applyQuaternion(view!).add(eye!)
      .sub(_elbow).setLength(upperLength).add(_elbow);
    upper.position.copy(upper.parent!.worldToLocal(_shoulder));
    upper.updateMatrixWorld(true);
    solveTwoBone(upper, lower, hand, _target, _elbow, 1, true);
    this.turnHand(lower, hand);
  }

  /**
   * A hand reaching past a comfortable bend brings its shoulder along, as the shoulder blade
   * does, so the elbow never locks straight. Swings the clavicle toward the target just enough.
   */
  private reachShoulder(clavicle: THREE.Bone, upper: THREE.Bone, lower: THREE.Bone, hand: THREE.Bone, target: THREE.Vector3, share: number) {
    const root = _ta.setFromMatrixPosition(clavicle.matrixWorld);
    const shoulder = _tb.setFromMatrixPosition(upper.matrixWorld);
    const elbow = _v.setFromMatrixPosition(lower.matrixWorld);
    const comfort = (shoulder.distanceTo(elbow) + elbow.distanceTo(_v2.setFromMatrixPosition(hand.matrixWorld))) * share;
    if (shoulder.distanceTo(target) <= comfort) return;
    const bone = shoulder.sub(root);
    const toTarget = _v.subVectors(target, root);
    const c = bone.length(), d = toTarget.length();
    // Swinging by `a` leaves (full - a) between the clavicle and the target; keep the swing
    // that puts the shoulder exactly at comfortable reach.
    const full = bone.angleTo(toTarget);
    const rest = Math.acos(THREE.MathUtils.clamp((d * d + c * c - comfort * comfort) / (2 * d * c), -1, 1));
    const swing = Math.min(full - rest, MAX_SHRUG);
    const axis = _v2.crossVectors(bone, toTarget);
    if (swing <= 0 || axis.lengthSq() < 1e-10) return;
    _arm[0] = upper; _arm[1] = lower; _arm[2] = hand;
    rotateBoneWorld(clavicle, _q.setFromAxisAngle(axis.normalize(), swing), true, _arm);
  }
}
