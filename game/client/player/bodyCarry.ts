import * as THREE from "three";
import { WEAPON_META } from "../assets/weapons";
import { WEAPONS, type WeaponId } from "../../shared/weapons";
import { LEAN_ANGLE } from "../../shared/lean";
import type { RigState } from "./CharacterRig";
import type { GripPose } from "./grip";
import { cutSeconds, drawSeconds, inspectSeconds, swingSeconds, type Handling } from "./handling";
import type { Locomotion } from "./locomotion";
import type { Shoulders } from "./posture";
import type { Recoil } from "./recoil";
import { damp, Spring } from "./spring";

/**
 * How a body seen from outside carries its weapon: up on the aim to shoot, lowered on the move,
 * across the chest or pumping with the arms in a sprint, always a little behind what the body does.
 * It places the weapon; the arms then reach for it (CharacterRig.solveArms). A hand with nothing to
 * hold works with the stride instead of hanging.
 */

/** Share of the first-person shove back and muzzle rise shown on a body seen from outside. */
const KICK_BACK = 0.6, KICK_RISE = 0.9;
/** Long-gun stance: chest turned right of the aim (rad) so the support shoulder leads. */
const RIFLE_STANCE = 0.28;
/** Seconds after a shot before the gun comes down off the aim again. */
const STAY_UP = 0.6;
/** The butt sits in the shoulder pocket, this far in from the shoulder joint. */
const STOCK_POCKET = 0.05;
/** The chest, seen from above, that a lowered gun's butt must stay out of (m). */
const TORSO_HALF_WIDTH = 0.15, TORSO_HALF_DEPTH = 0.12, TORSO_SKIN = 0.02;
/** Sprint carry: the butt (m: right, up, ahead of the upper chest) and the gun's turn (rad). */
const PORT_BUTT = [0.16, -0.32, 0.2] as const, PORT_PITCH = 0.66, PORT_YAW = 1.02, PORT_ROLL = -0.35;
/** Throwing a grenade: where a long gun waits in the left hand (m: right, up, ahead of the upper chest) and its turn (rad). */
const STOWED = [0.13, -0.17, 0.17] as const, STOWED_PITCH = -0.35, STOWED_YAW = 0.95, STOWED_ROLL = 0.25;
/** How far the chest goes into a blow, as a shot's shove the other way (m). */
const LUNGE = 0.16;
/** Reload: the gun's move (m: right, up, back from where it's held) and turn (rad). */
const RELOAD_OUT = [0.28, -0.1, -0.05] as const, RELOAD_PITCH = 0.35, RELOAD_YAW = -0.12, RELOAD_ROLL = -0.6;

/**
 * An arm hanging from its shoulder: the upper arm swung ahead of straight down, the elbow bent, the
 * elbow held out from the side and the forearm turned in across the body (all rad).
 */
interface ArmPose { swing: number; bend: number; out: number; in: number }
const arm = (swing: number, bend: number, out: number, inward: number): ArmPose => ({ swing, bend, out, in: inward });

const Y = new THREE.Vector3(0, 1, 0);
const _e = new THREE.Euler(), _q = new THREE.Quaternion();
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _at = new THREE.Vector3(), _turn = new THREE.Quaternion(), _scale = new THREE.Vector3();
const _pose = arm(0, 0, 0, 0);
const smooth = THREE.MathUtils.smoothstep, mix = THREE.MathUtils.lerp;

export class BodyCarry {
  readonly shoulders: Shoulders = { stance: 0, swing: 0, kick: 0, twist: 0 };
  /** 0..1: how far the left hand has let go of the weapon, and where it is then. */
  letGo = 0;
  readonly free = new THREE.Matrix4();
  /** Where each elbow points, and how much that says over the usual one. */
  readonly elbowL = new THREE.Vector3();
  readonly elbowR = new THREE.Vector3();
  rightSwings = 0;
  /** The arms' own right and ahead (the aim's, or a sprint's). */
  readonly right = new THREE.Vector3();
  readonly ahead = new THREE.Vector3();
  /** A weapon held in the right hand is put away while that hand throws a grenade. */
  away = false;

  /** Eased: lowered on the move, up on the aim, in the middle of a blade's move. */
  private low = 0;
  private up = 0;
  private act = 0;
  private lagYaw = new Spring(15, 0.55);
  private lagPitch = new Spring(14, 0.6);
  private lagRoll = new Spring(12, 0.55);
  private lagDrop = new Spring(13, 0.6);
  private twisting = new Spring(26, 0.75);
  private lunging = new Spring(26, 0.8);
  /** Bend of the hand being placed, up toward the thumb (rad). */
  private wrist = 0;
  private armLength: { upper: number; lower: number };

  constructor(private bones: Map<string, THREE.Bone>, private gun: THREE.Object3D) {
    this.armLength = { upper: bones.get("lowerarm_l")!.position.length(), lower: bones.get("hand_l")!.position.length() };
  }

  reset() {
    this.low = this.up = this.act = this.shoulders.stance = this.shoulders.swing = this.shoulders.twist = this.letGo = 0;
    for (const s of [this.lagYaw, this.lagPitch, this.lagRoll, this.lagDrop, this.twisting, this.lunging]) s.reset();
  }

  /** What the weapon asks of the chest this frame. `h` is the handling last shown. */
  prepare(dt: number, w: WeaponId, s: RigState, move: Locomotion, kick: Recoil, h: Handling) {
    const melee = !!WEAPONS[w].melee, oneHanded = w === "pistol" || w === "knife";
    const shot = s.sinceShot ?? -1, sliding = (s.slide ?? 0) > 0.5;
    const shooting = !melee && shot >= 0 && shot < STAY_UP;
    const up = s.ads > 0.5 || shooting;
    // A shot is fired from the shoulder: the gun is up there by the time it is seen going off.
    this.up = damp(this.up, up ? 1 : 0, shooting ? 32 : up ? 18 : 6, dt);
    const relaxed = move.moving && s.grounded && !sliding && !up && s.reload < 0 && s.sprint < 0.5;
    this.low = damp(this.low, relaxed ? 1 : 0, relaxed ? 5 : 14, dt);
    // A blade's cut, draw or flourish has the arms to itself; what follows a cut gives way to a run.
    let busy = false;
    if (melee) {
      const length = shot >= 0 ? swingSeconds(w, !!s.heavy, s.swing ?? 0) : 0;
      const cut = w === "katana" || !move.moving ? length - 0.12 : Math.min(length, cutSeconds(w) + 0.15);
      const draw = s.sinceDraw ?? -1, inspect = s.sinceInspect ?? -1;
      busy = shot >= 0 && shot < cut || draw >= 0 && draw < drawSeconds(w) - 0.12 || inspect >= 0 && inspect < inspectSeconds(w, s.trick) - 0.1;
    }
    this.act = damp(this.act, busy ? 1 : 0, busy ? 34 : 7, dt);

    const chest = this.shoulders;
    // Long guns are shot bladed: the chest turns right so the support arm can reach the handguard with
    // a bent elbow, and the head turns back onto the aim. Moving with the gun lowered, the shoulders
    // square up to the run.
    const stance = oneHanded ? 0 : (w === "katana" ? RIFLE_STANCE * 0.32 : RIFLE_STANCE) * (1 - Math.max(this.low, move.sprint));
    chest.stance = damp(chest.stance, stance, 10, dt);
    const loose = oneHanded || w === "katana" ? 0.15 + 0.13 * move.sprint : 0.07 + 0.1 * move.sprint;
    chest.swing = damp(chest.swing, loose * (1 - 0.75 * Math.max(this.up, this.act)), 10, dt);
    // A blow is thrown with the body: the chest turns the way the blade goes across it, and goes in with it.
    const blow = melee && shot >= 0 && shot < 0.75 ? this.act * smooth(shot, 0, 0.05) * (1 - smooth(shot, 0.32, 0.75)) : 0;
    let twist = THREE.MathUtils.clamp((w === "knife" ? -h.gun[0] : 0.1 - h.gun[0]) * 2.6, -0.55, 0.55) * blow, lunge = blow * smooth(shot, 0.06, 0.14);
    if (s.grenade) {
      // Wound up to throw, the throwing shoulder goes back; it comes through with the arm.
      const through = Math.max(smooth(-s.grenade.offset.z, 0.42, 0.58), smooth(-s.grenade.offset.y, 0.3, 0.55));
      twist += s.grenade.weight * mix(-0.34, 0.36, through);
      lunge += s.grenade.weight * through * 0.7;
    }
    chest.twist = this.twisting.step(twist, dt);
    chest.kick = kick.back - this.lunging.step(lunge, dt) * LUNGE;

    // The weapon has weight: it lags a turn, a jump and a landing, and swings a little past.
    const held = 1 - 0.85 * this.up;
    this.lagYaw.step(THREE.MathUtils.clamp(-move.turning * 0.026, -0.2, 0.2) * held, dt);
    this.lagRoll.step(THREE.MathUtils.clamp(-move.turning * 0.022, -0.18, 0.18) * held, dt);
    this.lagPitch.step((THREE.MathUtils.clamp(-move.vy * 0.022, -0.14, 0.16) * move.air - move.dip * 1.6) * held, dt);
    this.lagDrop.step((THREE.MathUtils.clamp(-move.vy * 0.009, -0.05, 0.05) * move.air - move.dip * 0.5) * (1 - 0.6 * this.up), dt);
  }

  /** Places the weapon on a posed body. `legYaw` is the hips' yaw off the aim. */
  place(w: WeaponId, s: RigState, move: Locomotion, legYaw: number, kick: Recoil, h: Handling, grip: GripPose) {
    // Sprinting, arms and weapon go with the run; otherwise with the aim.
    const yaw = s.yaw + legYaw * move.sprint;
    this.ahead.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    this.rightSwings = 0;
    if (WEAPONS[w].melee) this.placeBlade(w, s, move, yaw, h, grip);
    else this.placeGun(w, s, move, yaw, kick, h, grip);
    const toss = s.grenade?.weight ?? 0, oneHanded = w === "pistol" || w === "knife";
    this.away = oneHanded && toss > 0.4;
    if (toss > 1e-3) {
      if (!oneHanded && w !== "katana") {
        const at = _at.setFromMatrixPosition(this.bones.get("spine_03")!.matrixWorld);
        this.go(at, STOWED[0], STOWED[1], STOWED[2]);
        _turn.setFromEuler(_e.set(STOWED_PITCH, yaw + STOWED_YAW, STOWED_ROLL, "YXZ"));
        this.gun.position.lerp(at, toss);
        this.gun.quaternion.slerp(_turn, toss);
      }
      // The elbow is held out and up behind the hand.
      _v.setFromMatrixPosition(this.bones.get("upperarm_r")!.matrixWorld).addScaledVector(this.right, 0.5).addScaledVector(this.ahead, -0.15).addScaledVector(Y, -0.12);
      if (this.rightSwings > 0) this.elbowR.lerp(_v, toss); else this.elbowR.copy(_v);
      this.rightSwings = Math.max(this.rightSwings, toss);
    }
    this.placeFree(w, s, move);
  }

  /** Stock in the right shoulder (a revolver at arm's length), pointing along the aim, or lowered or carried from there. */
  private placeGun(w: WeaponId, s: RigState, move: Locomotion, yaw: number, kick: Recoil, h: Handling, grip: GripPose) {
    const meta = WEAPON_META[w], revolver = w === "pistol";
    const [hx, hy, hz, hPitch, hYaw, hRoll] = h.gun;
    // Reloading, the gun comes down to the right of the body and cants over, so the mag change
    // shows from the over-the-shoulder camera instead of happening behind the chest.
    const reloading = s.reload >= 0 ? smooth(s.reload, 0, 0.12) * (1 - smooth(s.reload, 0.88, 1)) : 0;
    const tilt = reloading * (revolver ? 0.5 : 1);
    const run = move.sprint * (1 - reloading) * (1 - this.up), low = this.low * (1 - run);
    // The gun rides the stride: side to side with the shoulders and down with each foot.
    const free = move.effort * (1 - move.air) * (1 - 0.8 * this.up) * (1 - 0.6 * reloading);
    const wave = move.wave(0.06) * free, step = move.footfall(0.05) * free;
    const breath = Math.sin(move.clock * 1.9 - 0.5) * (1 - 0.7 * this.up) * (1 - Math.min(1, move.effort));
    // At rest it is held a little off the eye, over the sights; aiming brings it up.
    const ready = (1 - this.up) * (1 - low) * (1 - run) * (1 - reloading);
    _e.set(
      s.pitch * (1 - tilt * 0.7) + kick.pitch * KICK_RISE + hPitch * 0.5 - low * (revolver ? 0.24 : 0.33) - ready * (revolver ? 0.03 : 0.07) - tilt * RELOAD_PITCH
        + this.lagPitch.value - step * 0.03 + breath * 0.007,
      yaw + hYaw + low * 0.14 + tilt * RELOAD_YAW + kick.yaw + this.lagYaw.value + wave * (revolver ? 0.07 : 0.05),
      hRoll - (s.lean ?? 0) * LEAN_ANGLE * 0.6 + tilt * RELOAD_ROLL + kick.roll + this.lagRoll.value - low * 0.12 + wave * 0.05, "YXZ");
    _turn.setFromEuler(_e);
    const at = _at.setFromMatrixPosition(this.bones.get(revolver ? "neck_01" : "upperarm_r")!.matrixWorld);
    _v.set(0, 0, -1).applyQuaternion(_turn);
    const reach = revolver ? 0.4 + 0.05 * this.up - 0.07 * low : meta.max[2] + 0.02;
    at.addScaledVector(_v, reach - kick.back * KICK_BACK);
    // Handling lifts the gun into the first-person view; seen from outside, the same move
    // lowers it in front of the chest, the stock dropping toward the right armpit. It never
    // comes back toward the body: the first-person pull toward the eye would bury the stock.
    const lift = Math.max(0, hy) * 1.5;
    this.go(at, hx * 0.5 + (revolver ? 0.02 + 0.05 * low : -STOCK_POCKET) + lift * 0.3 + tilt * RELOAD_OUT[0] + wave * 0.014,
      (revolver ? -0.06 : -0.035) + this.up * 0.03 - ready * (revolver ? 0.03 : 0.035) - low * (revolver ? 0.13 : 0.1) + Math.min(0, hy) - lift * 1.1 + tilt * RELOAD_OUT[1]
        + this.lagDrop.value - step * 0.012 + breath * 0.004,
      -(Math.min(0, hz) - lift * 0.4 + tilt * RELOAD_OUT[2]));
    this.gun.position.copy(at);
    this.gun.quaternion.copy(_turn);
    if (revolver) {
      // On the run the arm folds and works with the other one, the muzzle kept down ahead.
      const pump = Math.max(run, low * 0.55 * smooth(move.effort, 0.4, 0.9));
      if (pump > 1e-3) {
        const swing = move.wave(0.04) * move.effort;
        set(_pose, -0.42 + swing * mix(0.3, 0.55, run), 1.5 - swing * mix(0.05, 0.28, run), 0.16, 0.12 + 0.1 * swing);
        this.hang("r", _pose, _m, this.elbowR);
        this.holdBy(_m, grip.right.grip.matrix, pump);
        this.rightSwings = pump;
      }
    } else {
      if (run > 1e-3) this.portArms(run, yaw, meta.max[2], move);
      this.clearTorso(meta.max[2]);
    }
  }

  /**
   * Sprinting, `k` of the way: a long gun carried diagonally across the chest, butt low at the right
   * hip and muzzle up past the left shoulder, as soldiers run with a rifle. The arms still work, so it rocks.
   */
  private portArms(k: number, yaw: number, stock: number, move: Locomotion) {
    const rock = move.wave(0.05) * move.effort, step = move.footfall(0.06) * move.effort;
    const butt = _at.setFromMatrixPosition(this.bones.get("spine_03")!.matrixWorld);
    this.go(butt, PORT_BUTT[0] + rock * 0.045, PORT_BUTT[1] - step * 0.02 + this.lagDrop.value, PORT_BUTT[2] + rock * 0.03);
    _turn.setFromEuler(_e.set(PORT_PITCH - rock * 0.1 + this.lagPitch.value, yaw + PORT_YAW + rock * 0.16 + this.lagYaw.value, PORT_ROLL - rock * 0.14 + this.lagRoll.value, "YXZ"));
    // The butt sits `stock` behind the gun's origin.
    butt.add(_v.set(0, 0, -stock).applyQuaternion(_turn));
    this.gun.position.lerp(butt, k);
    this.gun.quaternion.slerp(_turn, k);
  }

  /**
   * Slides the gun forward along the aim until its butt is outside the chest. The torso is an
   * ellipse around the upper spine (seen from above), between the hips and the neck.
   */
  private clearTorso(stock: number) {
    const chest = _v.setFromMatrixPosition(this.bones.get("spine_03")!.matrixWorld);
    const hips = this.bones.get("pelvis")!.matrixWorld.elements[13];
    const butt = _v2.set(0, 0, stock).applyQuaternion(this.gun.quaternion).add(this.gun.position);
    if (butt.y < hips - 0.1 || butt.y > chest.y + 0.3) return;
    butt.sub(chest);
    const side = butt.dot(this.right) / TORSO_HALF_WIDTH;
    if (Math.abs(side) >= 1) return;
    const push = TORSO_HALF_DEPTH * Math.sqrt(1 - side * side) + TORSO_SKIN - butt.dot(this.ahead);
    if (push > 0) this.gun.position.addScaledVector(this.ahead, push);
  }

  /** A blade: through its moves as its clips have it, otherwise carried. */
  private placeBlade(w: WeaponId, s: RigState, move: Locomotion, yaw: number, h: Handling, grip: GripPose) {
    const knife = w === "knife";
    const [hx, hy, hz, hPitch, hYaw, hRoll] = h.gun;
    if (this.act > 1e-3) {
      const at = _at.setFromMatrixPosition(this.bones.get("spine_03")!.matrixWorld);
      // First person hardly shows a thrust going in: from outside the arm goes after it.
      const reach = this.lunging.value;
      this.go(at, knife ? 0.225 + hx : 0.085 + hx * 0.7, (knife ? 0.025 - reach * 0.05 : 0.075) + hy, -(knife ? -0.23 + hz : -0.21 + hz * 0.52) + reach * (knife ? 0.17 : 0.06));
      this.gun.position.copy(at);
      // The body's own turn first, then the blade's in front of it: its clips turn it every way.
      this.gun.quaternion.setFromEuler(_e.set(s.pitch * 0.8, yaw, -(s.lean ?? 0) * LEAN_ANGLE, "YXZ"))
        .multiply(_q.setFromEuler(_e.set(hPitch, hYaw, hRoll, "YXZ")));
      if (!knife) this.clearTorso(WEAPON_META[w].max[2]);
    }
    if (this.act > 0.999) return;
    const rest = 1 - this.act, run = move.sprint, effort = move.effort * (1 - move.air);
    const swing = move.wave(0.04) * effort;
    if (knife) {
      // Low and ahead of the hip, ready; at a run it works with the arms, blade forward in the fist.
      const go = smooth(effort, 0.1, 0.85);
      set(_pose, mix(0.12, -0.3 + swing * mix(0.42, 0.95, run), go) + this.lagPitch.value * 0.6, mix(1.25, 1.45 + swing * mix(0.1, 0.35, run), go) + s.pitch * 0.4 * (1 - run), mix(0.3, 0.2, go), mix(0.3, 0.06 + 0.24 * swing, go));
      this.wrist = -move.wave(0.27) * effort * 0.18;
      this.hang("r", _pose, _m, this.elbowR);
      this.wrist = 0;
      this.holdBy(_m, grip.right.grip.matrix, rest);
      this.rightSwings = rest;
      return;
    }
    // Sheathed at the right hip, the hand on the scabbard keeping it there: the handle leads, the end trails.
    const hip = _at.setFromMatrixPosition(this.bones.get("pelvis")!.matrixWorld);
    this.go(hip, 0.2 + swing * 0.015, 0.1 + this.lagDrop.value - move.footfall(0.08) * 0.015 * effort, 0.2 - 0.1 * run);
    _turn.setFromEuler(_e.set(-0.35 - 0.12 * run + move.footfall(0.1) * 0.05 * effort + this.lagPitch.value, yaw + Math.PI + 0.22 - swing * 0.1 + this.lagYaw.value, Math.PI, "YXZ"));
    this.gun.position.lerp(hip, rest);
    this.gun.quaternion.slerp(_turn, rest);
  }

  /** The left hand of a one-handed weapon, or of a sword at a run: on guard at rest, pumping on the move, out for balance in the air. */
  private placeFree(w: WeaponId, s: RigState, move: Locomotion) {
    this.letGo = w === "knife" || w === "pistol" ? 1 : w === "katana" ? smooth(move.sprint, 0.1, 0.9) * (1 - this.act) : 0;
    if (this.letGo <= 0) return;
    const effort = move.effort * (1 - move.air), go = smooth(effort, 0.05, 0.8), swing = -move.wave(0.04) * effort;
    const breath = Math.sin(move.clock * 1.9) * 0.02, knife = w === "knife";
    set(_pose,
      mix(knife ? 0.42 : 0.1, -0.3 + swing * mix(0.62, 0.95, move.sprint), go) + breath,
      mix(knife ? 1.75 : 1.4, 1.5 + swing * mix(0.2, 0.38, move.sprint), go) - breath,
      mix(knife ? 0.32 : 0.24, 0.24, go), mix(knife ? 0.45 : 0.6, 0.06 + 0.3 * swing, go));
    // Loose at the wrist: the hand is a little behind the arm it hangs on.
    this.wrist = move.wave(0.27) * effort * 0.22 + breath;
    if (move.air > 0.001) {
      const fall = Math.max(0, Math.min(1, -move.vy / 5));
      blend(_pose, 0.1 + 0.25 * fall, 1.15 - 0.2 * fall, 0.55 + 0.3 * fall, -0.1, move.air * 0.8);
    }
    this.hang("l", _pose, this.free, this.elbowL);
    this.wrist = 0;
  }

  /** Works out where a hanging arm has its hand (the bone's transform, the palm inward and the thumb leading) and its elbow. */
  private hang(side: "r" | "l", p: ArmPose, hand: THREE.Matrix4, elbow: THREE.Vector3) {
    const out = side === "r" ? 1 : -1, { upper, lower } = this.armLength;
    elbow.setFromMatrixPosition(this.bones.get(`upperarm_${side}`)!.matrixWorld);
    const flat = Math.cos(p.out);
    elbow.addScaledVector(this.ahead, upper * Math.sin(p.swing) * flat).addScaledVector(Y, -upper * Math.cos(p.swing) * flat).addScaledVector(this.right, out * upper * Math.sin(p.out));
    const a = p.swing + p.bend, across = Math.cos(p.in);
    _y.copy(this.ahead).multiplyScalar(Math.sin(a) * across).addScaledVector(Y, -Math.cos(a) * across).addScaledVector(this.right, -out * Math.sin(p.in)).normalize();
    _z.copy(Y).multiplyScalar(Math.sin(a)).addScaledVector(this.ahead, Math.cos(a));
    _z.addScaledVector(_y, -_z.dot(_y)).normalize();
    _x.crossVectors(_y, _z);
    _v3.copy(elbow).addScaledVector(_y, lower);
    if (this.wrist) { _y.applyAxisAngle(_x, this.wrist); _z.applyAxisAngle(_x, this.wrist); }
    hand.makeBasis(_x, _y, _z).setPosition(_v3);
    // The elbow only says which way to bend: further out is steadier.
    elbow.addScaledVector(_v3.sub(elbow), -0.4);
  }

  /** Brings the weapon `k` of the way to where the hand `hand` holds it by `grip`. */
  private holdBy(hand: THREE.Matrix4, grip: THREE.Matrix4, k: number) {
    _m2.copy(grip).invert().premultiply(hand).decompose(_at, _turn, _scale);
    this.gun.position.lerp(_at, k);
    this.gun.quaternion.slerp(_turn, k);
  }

  /** Moves a point right, up and ahead of the way the arms face. */
  private go(p: THREE.Vector3, right: number, up: number, ahead: number) {
    p.addScaledVector(this.right, right).addScaledVector(this.ahead, ahead).y += up;
    return p;
  }
}

function set(p: ArmPose, swing: number, bend: number, out: number, inward: number) {
  p.swing = swing; p.bend = bend; p.out = out; p.in = inward;
}

function blend(p: ArmPose, swing: number, bend: number, out: number, inward: number, k: number) {
  set(p, mix(p.swing, swing, k), mix(p.bend, bend, k), mix(p.out, out, k), mix(p.in, inward, k));
}
