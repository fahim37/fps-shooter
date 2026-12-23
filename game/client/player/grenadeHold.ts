import * as THREE from "three";
import { gripPose } from "./grip";
import { BODY_HAND_OFFSET } from "./viewArms";
import type { RigState } from "./CharacterRig";

/**
 * Pulling the pin, holding a grenade ready and throwing it. The keys move the grenade; the hands
 * go where the baked holds (gripSolver.ts, "grenade") have them on it. The grenade leaves from
 * where it is seen, so its path here is where a throw starts.
 */

/** How far through the throw motion the grenade leaves the hand. */
export const THROW_RELEASE = 0.14;
/** Seconds the pin pull takes, from pressing the key to the arm cocked to throw. */
const PIN_PULL_SECONDS = 0.7;

/** [at, x, y, z (the grenade's centre in view space, m), pitch, yaw, roll (rad)] */
type Key = readonly [number, number, number, number, number, number, number];

/** Held up in front while the pin is pulled, the ring toward the left hand. */
const PIN_POSE = [0.066, -0.118, -0.345, 0.26, 0.5, 0.06] as const;
/** Cocked beside the head, whipped over to the release with the palm turning down, then followed through down and across. */
const OVERHAND: Key[] = [
  [0, 0.168, -0.12, -0.36, 0.5, 0.42, -0.05],
  [0.06, 0.178, -0.07, -0.38, 0.75, 0.3, -0.12],
  [THROW_RELEASE, 0.075, -0.062, -0.67, -0.12, 0.2, 0.75],
  [0.27, -0.02, -0.21, -0.66, -0.85, 0.3, 1.3],
  [0.55, -0.12, -0.49, -0.5, -1.35, 0.4, 1.45],
  [1, -0.14, -0.72, -0.42, -1.4, 0.4, 1.45],
];
/** Held low with the palm up, swung forward and up, then dropped away. */
const UNDERHAND: Key[] = [
  [0, 0.125, -0.185, -0.37, 0.05, 0.3, -0.45],
  [0.05, 0.13, -0.21, -0.36, -0.2, 0.2, -0.55],
  [THROW_RELEASE, 0.055, -0.15, -0.6, 0.6, 0, -0.95],
  [0.3, 0.03, -0.1, -0.64, 1.05, 0, -0.95],
  [0.6, 0.05, -0.36, -0.52, 0.5, 0, -0.6],
  [1, 0.06, -0.66, -0.42, 0, 0, -0.4],
];
/** With the pin out the left hand is held out ahead for balance, palm down; it drops away as the arm comes through. */
const BALANCE = new THREE.Vector3(-0.205, -0.165, -0.43);
const BALANCE_TURN = (() => {
  // The left palm faces its bone's +X, its fingers run along +Y.
  const palm = new THREE.Vector3(0.42, -0.9, 0.05).normalize(), fingers = new THREE.Vector3(0.25, 0.12, -1).projectOnPlane(palm).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(palm, fingers, new THREE.Vector3().crossVectors(palm, fingers)));
})();
/** Which way the pin comes out (view space), and how far it is carried before it is dropped (m). */
const PULL_WAY = new THREE.Vector3(-0.9, -0.3, 0.32).normalize();
const PULL_FAR = 0.17;
/** The wrist turns the ring as it yanks (rad). */
const PULL_TURN = 0.5;

/** A smooth path through the keys, still at both ends. */
function along(keys: Key[], at: number, out: number[]) {
  let i = 0;
  while (i < keys.length - 2 && at >= keys[i + 1][0]) i++;
  const a = keys[i], b = keys[i + 1], before = keys[i - 1], after = keys[i + 2];
  const span = b[0] - a[0], u = THREE.MathUtils.clamp((at - a[0]) / span, 0, 1), u2 = u * u, u3 = u2 * u;
  for (let k = 0; k < 6; k++) {
    const p = a[k + 1], q = b[k + 1];
    const from = before ? (q - before[k + 1]) / (b[0] - before[0]) * span : 0, to = after ? (after[k + 1] - p) / (after[0] - a[0]) * span : 0;
    out[k] = (2 * u3 - 3 * u2 + 1) * p + (u3 - 2 * u2 + u) * from + (3 * u2 - 2 * u3) * q + (u3 - u2) * to;
  }
  return out;
}

const smooth = (x: number, from: number, to: number) => THREE.MathUtils.smoothstep(x, from, to);
const _over = [0, 0, 0, 0, 0, 0], _under = [0, 0, 0, 0, 0, 0];
const _e = new THREE.Euler(), _v = new THREE.Vector3(), _scale = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
const _at = new THREE.Matrix4(), _hand = new THREE.Matrix4(), _pin = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _drift = new THREE.Vector3();
const AHEAD = new THREE.Vector3(0, 0, 1);

/** The baked holds as plain placements: the hand bones are stored at the size they are drawn. */
let holds: { right: THREE.Matrix4; left: THREE.Matrix4; offRight: THREE.Matrix4; offLeft: THREE.Matrix4 } | null = null;
function gripsOn() {
  if (holds) return holds;
  const grip = gripPose("grenade");
  const [right, left] = [grip.right.grip, grip.left.support].map((pose) => {
    pose.matrix.decompose(_v, _q, _scale);
    return new THREE.Matrix4().compose(_v, _q, _one);
  });
  return holds = { right, left, offRight: right.clone().invert(), offLeft: left.clone().invert() };
}

export interface GrenadeMoment {
  /** 0..1 how far a grenade is out, and 1 → 0 while it is being thrown. */
  hold: number; throwing: number;
  /** Seconds since its pin was pulled. */
  sincePull: number;
  lob: boolean;
  /** The view's own sway, which the hand goes with. */
  sway: { x: number; y: number }; rise: number;
}

/** The hands around a grenade, for the arms' IK (`RigState.grenade`), and the grenade in them. */
export class GrenadeArm {
  /** 0 for an overhand throw, 1 for an underhand lob, eased between. */
  private lob = 0;
  /** How far the arm was cocked when the throw began. */
  private cocked = 0;
  /** 0..1 how far out the pin has come, and once it is let go, how it falls. */
  private pulled = 0;
  private readonly dropped = { for: -1, at: new THREE.Vector3(), turn: new THREE.Quaternion() };
  private dt = 0;
  private readonly state = {
    weight: 0, offset: new THREE.Vector3(), turn: new THREE.Quaternion(), open: 0,
    left: { weight: 0, offset: new THREE.Vector3(), turn: new THREE.Quaternion(), open: 0 },
  };

  /** Moves on by `dt` seconds; undefined with no grenade out. */
  update(dt: number, m: GrenadeMoment): RigState["grenade"] {
    const throwing = m.throwing > 0;
    this.lob += ((m.lob ? 1 : 0) - this.lob) * Math.min(1, dt * 10);
    const weight = throwing ? Math.min(1, m.throwing / 0.3) : m.hold;
    if (weight <= 1e-3) return undefined;
    const progress = throwing ? 1 - m.throwing : 0;
    const pose = along(OVERHAND, progress, _over), under = along(UNDERHAND, progress, _under);
    for (let i = 0; i < 6; i++) pose[i] += (under[i] - pose[i]) * this.lob;
    // The left hand reaches over, pinches the ring, works it loose, yanks it out and drops it. Only
    // then is the arm cocked, or as it throws, if it is thrown first.
    const t = Math.min(1, m.sincePull / PIN_PULL_SECONDS);
    if (!throwing) this.cocked = smooth(t, 0.52, 0.95);
    const cock = throwing ? this.cocked + (1 - this.cocked) * smooth(progress, 0, THROW_RELEASE * 0.7) : this.cocked;
    for (let i = 0; i < 6; i++) pose[i] = PIN_POSE[i] + (pose[i] - PIN_POSE[i]) * cock;
    // The hands pull against each other until the pin gives; then this one springs back.
    const strain = smooth(t, 0.3, 0.4) * (1 - smooth(t, 0.4, 0.45)), give = smooth(t, 0.41, 0.47) * (1 - smooth(t, 0.47, 0.72));
    pose[0] += give * 0.016 - strain * 0.011; pose[1] += give * 0.004 - strain * 0.003; pose[5] += strain * 0.1 - give * 0.13;
    const breath = Math.sin(m.sincePull * 1.9) * 0.0022;
    const { offset, turn, left } = this.state;
    _q.setFromEuler(_e.set(pose[3], pose[4], pose[5], "YXZ"));
    _at.compose(_v.set(pose[0] + m.sway.x, pose[1] + m.rise * 0.5 + m.sway.y + breath, pose[2]), _q, _one);
    const holds = gripsOn();
    _hand.multiplyMatrices(_at, holds.right).decompose(offset, turn, _scale);
    this.state.weight = weight;
    // The fingers fly open as it leaves, and hang loose after.
    this.state.open = throwing ? smooth(progress, THROW_RELEASE * 0.75, THROW_RELEASE * 1.15) * (1 - 0.45 * smooth(progress, 0.3, 0.7)) : 0;
    this.pulled = smooth(t, 0.4, 0.55);
    this.dt = dt;
    if (t < 0.5) this.dropped.for = -1;
    left.weight = smooth(t, 0, 0.27) * weight;
    left.open = 0.75 * (1 - smooth(t, 0.17, 0.3)) + 0.55 * smooth(t, 0.55, 0.65);
    _hand.multiplyMatrices(_at, holds.left).decompose(left.offset, left.turn, _scale);
    left.offset.addScaledVector(PULL_WAY, this.pulled * PULL_FAR - strain * 0.007);
    left.turn.premultiply(_q2.setFromAxisAngle(AHEAD, this.pulled * PULL_TURN));
    const out = throwing ? 1 : smooth(t, 0.56, 1);
    if (out > 0) {
      const through = throwing ? smooth(progress, 0.02, 0.4) : 0;
      _v.copy(BALANCE).add(_drift.set(m.sway.x * 1.4 - through * 0.05, m.sway.y * 1.4 + m.rise * 0.4 + breath * 1.5 - through * 0.42, through * 0.16));
      left.offset.lerp(_v, out);
      left.turn.slerp(_q2.copy(BALANCE_TURN), out);
    }
    return this.state;
  }

  /** Where the hand lets go of the grenade it is holding ready (view space). */
  release(out: THREE.Vector3) {
    const over = along(OVERHAND, THROW_RELEASE, _over), under = along(UNDERHAND, THROW_RELEASE, _under);
    return out.set(over[0], over[1], over[2]).lerp(_v.set(under[0], under[1], under[2]), this.lob);
  }

  /**
   * Puts the grenade in the hand `right` as drawn: the bones' world matrices, their own size taken
   * off. `left` is only given up close, where that hand has the pin.
   */
  place(group: THREE.Object3D, pin: THREE.Object3D, right: THREE.Object3D, left: THREE.Object3D | undefined) {
    const holds = gripsOn();
    _hand.copy(right.matrixWorld).scale(_v.setScalar(1 / right.scale.x));
    // A body seen from outside wears thicker gloves, its hand set off from the hold by as much.
    if (!left) _hand.multiply(_at.makeTranslation(-BODY_HAND_OFFSET[0], -BODY_HAND_OFFSET[1], -BODY_HAND_OFFSET[2]));
    _hand.multiply(holds.offRight).decompose(group.position, group.quaternion, group.scale);
    pin.position.set(0, 0, 0);
    pin.quaternion.identity();
    const { dropped } = this;
    pin.visible = !!left && dropped.for < 0.4;
    if (!left || !pin.visible || this.pulled <= 0) return;
    group.updateMatrixWorld(true);
    if (dropped.for < 0) {
      _pin.copy(left.matrixWorld).scale(_v.setScalar(1 / left.scale.x)).multiply(holds.offLeft).decompose(dropped.at, dropped.turn, _scale);
      if (this.pulled === 1 && this.state.left.open > 0.25) dropped.for = 0;
    } else {
      dropped.for += this.dt;
      dropped.at.y -= 9.8 * dropped.for * this.dt;
    }
    _pin.compose(dropped.at, dropped.turn, _one).premultiply(_at.copy(group.matrixWorld).invert()).decompose(pin.position, pin.quaternion, _scale);
  }
}
