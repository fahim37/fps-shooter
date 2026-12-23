import * as THREE from "three";
import { gripPose } from "./grip";
import type { WeaponId } from "../../shared/weapons";

/**
 * Blade motion written the way it is seen: where the fist is on the screen, which way the blade
 * points across it, how far the tip leans away from the eye and how the blade is rolled. Keys like
 * that can be read straight off a picture. They are joined into one smooth path in space.
 */

/** Half the first-person lens (radians) and the shape of the screen the keys are written for. */
const HALF_LENS = THREE.MathUtils.degToRad(58) / 2;
const ASPECT = 16 / 9;

export interface Look {
  /** The fist on the screen: 0,0 top left, 1,1 bottom right. Off it is fine. */
  at: readonly [number, number];
  /** How far ahead of the eye the fist is (m). */
  far: number;
  /** The blade on the screen (degrees): 0 points right, 90 up, 180 left. Keep counting past 360 through a spin. */
  point: number;
  /** Degrees the tip leans away from the eye (negative: toward it). */
  lean?: number;
  /** Degrees the blade is rolled about itself. At 0 the spine is on the counter-clockwise side; at 180 the edge is. */
  roll?: number;
}

/** How a free right hand is turned, as seen on the screen. */
export interface Aim {
  /** Which way the fingers point (degrees, as `Look.point`). */
  dir: number;
  /** Degrees they lean away from the eye. */
  lean?: number;
  /** Degrees the hand is rolled about them. At 0 the palm faces the eye; at 90, fingers to the left, it faces down with the thumb toward the eye; at 180 the back of the hand faces it. */
  roll: number;
}

export function aimTurn(aim: Aim, out = new THREE.Quaternion()) {
  const a = rad(aim.dir), lean = rad(aim.lean ?? 0);
  // The hand bone: +Y along the fingers, +Z toward the thumb, the back of the right hand toward +X.
  _y.set(Math.cos(a) * Math.cos(lean), Math.sin(a) * Math.cos(lean), -Math.sin(lean));
  _z.set(Math.sin(a), -Math.cos(a), 0);
  _x.crossVectors(_y, _z);
  out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
  return out.multiply(_q.setFromAxisAngle(_z.set(0, 1, 0), -rad(aim.roll)));
}

/** A blade's place in view space: its fist and its turn. */
export interface PathKey { t: number; fist: THREE.Vector3; turn: THREE.Quaternion; still: boolean }

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const rad = THREE.MathUtils.degToRad;

export function lookTurn(look: Look, out = new THREE.Quaternion()) {
  const a = rad(look.point), lean = rad(look.lean ?? 0);
  // Weapons point along -Z, spine up +Y.
  _z.set(-Math.cos(a) * Math.cos(lean), -Math.sin(a) * Math.cos(lean), Math.sin(lean));
  _y.set(-Math.sin(a), Math.cos(a), 0);
  _x.crossVectors(_y, _z);
  out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
  return out.multiply(_q.setFromAxisAngle(_z.set(0, 0, 1), rad(look.roll ?? 0)));
}
const _q = new THREE.Quaternion();

export function lookFist(look: Look, out = new THREE.Vector3()) {
  const h = Math.tan(HALF_LENS) * look.far;
  return out.set((look.at[0] * 2 - 1) * h * ASPECT, (1 - look.at[1] * 2) * h, -look.far);
}

/** Path keys from looks, times in seconds. A key marked "still" is come to rest at, not swept through. */
export function path(keys: readonly (readonly [number, Look] | readonly [number, Look, "still"])[]): PathKey[] {
  const out = keys.map(([t, look, still]) => ({ t, fist: lookFist(look), turn: lookTurn(look), still: still === "still" }));
  for (let i = 1; i < out.length; i++) if (out[i].turn.dot(out[i - 1].turn) < 0) out[i].turn.set(-out[i].turn.x, -out[i].turn.y, -out[i].turn.z, -out[i].turn.w);
  return out;
}

const _va = new THREE.Vector3(), _vb = new THREE.Vector3();
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qc = new THREE.Quaternion(), _qd = new THREE.Quaternion(), _inv = new THREE.Quaternion();

/** The turn from a to b as an axis times its angle. */
function turnBetween(a: THREE.Quaternion, b: THREE.Quaternion, out: THREE.Vector3) {
  _inv.copy(a).invert().multiply(b);
  if (_inv.w < 0) _inv.set(-_inv.x, -_inv.y, -_inv.z, -_inv.w);
  const s = Math.sqrt(Math.max(0, 1 - _inv.w * _inv.w));
  const angle = 2 * Math.atan2(s, _inv.w);
  return out.set(_inv.x, _inv.y, _inv.z).multiplyScalar(s < 1e-5 ? 2 : angle / s);
}

function turnBy(q: THREE.Quaternion, axisAngle: THREE.Vector3, scale: number, out: THREE.Quaternion) {
  const angle = axisAngle.length();
  if (angle < 1e-6) return out.copy(q);
  return out.copy(q).multiply(_inv.setFromAxisAngle(_x.copy(axisAngle).divideScalar(angle), angle * scale));
}

/**
 * The speed carried through a key: none at a still one or an end, otherwise between the speeds
 * either side, but never so much that the curve swings out past the key.
 */
function through(before: THREE.Vector3, after: THREE.Vector3, dt0: number, dt1: number, out: THREE.Vector3) {
  _va.copy(before).divideScalar(dt0);
  _vb.copy(after).divideScalar(dt1);
  const slow = Math.min(_va.length(), _vb.length());
  out.copy(_va).multiplyScalar(dt1).addScaledVector(_vb, dt0).divideScalar(dt0 + dt1);
  const speed = out.length(), along = _va.dot(_vb);
  // Turning back on itself, it comes to rest there.
  if (along <= 0 || speed < 1e-9) return out.set(0, 0, 0);
  return out.multiplyScalar(Math.min(1, (slow * 1.6) / speed));
}

interface Speeds { fist: THREE.Vector3; turn: THREE.Vector3 }
const speeds = new WeakMap<PathKey[], Speeds[]>();
function speedsOf(keys: PathKey[]) {
  let list = speeds.get(keys);
  if (list) return list;
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  list = keys.map((key, i) => {
    const none = { fist: new THREE.Vector3(), turn: new THREE.Vector3() };
    const prev = keys[i - 1], next = keys[i + 1];
    if (!prev || !next || key.still) return none;
    const dt0 = key.t - prev.t, dt1 = next.t - key.t;
    through(a.subVectors(key.fist, prev.fist), b.subVectors(next.fist, key.fist), dt0, dt1, none.fist);
    through(turnBetween(prev.turn, key.turn, a), turnBetween(key.turn, next.turn, b), dt0, dt1, none.turn);
    return none;
  });
  speeds.set(keys, list);
  return list;
}

/** Where the path is at `t` seconds. */
export function samplePath(keys: PathKey[], t: number, fist: THREE.Vector3, turn: THREE.Quaternion) {
  const last = keys.length - 1;
  let i = 0;
  while (i < last && t >= keys[i + 1].t) i++;
  const a = keys[i];
  if (i === last || t <= a.t) { fist.copy(a.fist); turn.copy(a.turn); return; }
  const b = keys[i + 1], dt = b.t - a.t, u = (t - a.t) / dt, v = 1 - u;
  const s = speedsOf(keys), sa = s[i], sb = s[i + 1];
  // Bézier curves with their inner points a third of the way along each key's speed.
  fist.copy(a.fist).multiplyScalar(v * v * v + 3 * v * v * u).addScaledVector(sa.fist, v * v * u * dt)
    .addScaledVector(b.fist, u * u * u + 3 * v * u * u).addScaledVector(sb.fist, -v * u * u * dt);
  turnBy(a.turn, sa.turn, dt / 3, _qa);
  turnBy(b.turn, sb.turn, -dt / 3, _qb);
  _qc.slerpQuaternions(a.turn, _qa, u);
  _qd.slerpQuaternions(_qa, _qb, u);
  turn.slerpQuaternions(_qb, b.turn, u);
  _qc.slerp(_qd, u);
  _qd.slerp(turn, u);
  turn.slerpQuaternions(_qc, _qd, u);
}

/** Where a hand's fist closes round the weapon, weapon space (m): the middle of its curled fingers. */
export function fistOn(weapon: WeaponId, side: "right" | "left"): THREE.Vector3 {
  const pose = gripPose(weapon)[side], hand = "grip" in pose ? pose.grip : (pose as { support: { matrix: THREE.Matrix4 } }).support;
  return new THREE.Vector3().setFromMatrixPosition(hand.matrix);
}
