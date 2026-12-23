import * as THREE from "three";
import { instantiateCharacter, type CharacterInstance, type CharacterTemplate, type ClipName } from "../assets/characters";
import { LEAN_ANGLE } from "../../shared/lean";
import { Footing } from "./footing";
import { refresh } from "./ik";
import { CLIP_STRIDE, GAITS, type Drive, type Locomotion } from "./locomotion";
import { wrapAngle } from "./spring";

/**
 * Puts a body's movement (locomotion.ts) on its skeleton, over the pose its clips gave it: the legs
 * step where the body is really going and stay where they are planted, the hips swing, sink and
 * lean, and the chest works against them. Worked out in the frame of the hips (+X the body's left,
 * +Z ahead) with plain rotations, so a body costs a handful of matrices rather than hundreds.
 */

/** Chest lean (rad, from upright) carried while moving on foot, and how far back it sits in a slide. */
const CHEST_LEAN = 0.12, SLIDE_LEAN_BACK = 0.42;
/** The clips' feet pass under the body here (m ahead of it): strides are scaled about it. */
const UNDER = -0.06;
/** A crouched step: share of the stride each foot is on the ground, how high it is carried over (m) and where it passes under the body (m ahead). */
const CROUCH_DUTY = 0.6, CROUCH_LIFT = 0.13, CROUCH_UNDER = -0.09;
/** How much higher than the clips the hips ride at a run (m): they squat through every step. */
const TALLER = 0.015;
/** A leg is never straighter than this share of its length. */
const REACH = 0.985;
/** The hips give way this far at most for feet out of reach (m). */
const MAX_SINK = 0.14;
/** How fast a foot eases from where it was to where a new kind of step puts it (1/s). */
const EASE_IN = 13;
/** The body leans about its head, which others aim at: hips and feet go this far (m per rad) the other way. */
const HIPS_BACK = 0.5, FEET_BACK = 1.05;
/** How far (rad per metre of shove) the chest rocks back with a shot. */
const KICK_ROCK = 1.1;

interface Leg {
  thigh: THREE.Bone; calf: THREE.Bone; foot: THREE.Bone; ball: THREE.Vector3;
  side: 1 | -1;
  /** Where the foot was last drawn: in the world, and turned in the frame of the hips. */
  drawn: THREE.Vector3; drawnTurn: THREE.Quaternion;
  /** What is left of a change-over: added to the foot's place, easing away. */
  offset: THREE.Vector3; offsetTurn: THREE.Quaternion;
}

/** A foot at rest in a clip, body space: ankle, its turn, and which way the knee bends. */
interface Rest { ankle: THREE.Vector3; turn: THREE.Quaternion; knee: THREE.Vector3 }
interface Stances {
  stand: [Rest, Rest]; crouch: [Rest, Rest];
  /** Each foot flat on the ground and pointing straight ahead, and the height of its toe joint then (m). */
  flat: [THREE.Quaternion, THREE.Quaternion]; toe: number;
  /** Mean height of the hips over each clip (m), by GAITS. */
  hips: number[];
  /**
   * Per clip and foot, through the stride: how far up (m) the foot is moved to stand on the ground while it
   * carries weight. The clips were made on shorter legs, so on these its feet hover or dig in.
   */
  ground: ([Float32Array, Float32Array] | null)[];
}
/** Steps through a stride at which `ground` is sampled. */
const SAMPLES = 32;

const stances = new WeakMap<CharacterTemplate, Stances | null>();

function stancesOf(template: CharacterTemplate) {
  let s = stances.get(template);
  if (s !== undefined) return s;
  const inst = instantiateCharacter(template, 0);
  if (!inst.bones.has("foot_l") || !inst.bones.has("ball_l")) { stances.set(template, null); return null; }
  const mixer = new THREE.AnimationMixer(inst.root);
  const at = (name: string) => inst.bones.get(name)!.getWorldPosition(new THREE.Vector3());
  inst.root.updateMatrixWorld(true);
  // As modelled, it stands flat on the ground.
  const toe = at("ball_l").y;
  const rest = (clip: ClipName) => {
    mixer.stopAllAction();
    mixer.clipAction(template.full.get(clip)!).play();
    mixer.update(0);
    inst.root.updateMatrixWorld(true);
    return ["l", "r"].map((side): Rest => {
      const hip = at(`thigh_${side}`), ankle = at(`foot_${side}`), knee = at(`calf_${side}`);
      ankle.y += toe - at(`ball_${side}`).y;
      return { ankle, turn: inst.bones.get(`foot_${side}`)!.getWorldQuaternion(new THREE.Quaternion()), knee: bend(hip, knee, ankle, new THREE.Vector3()) };
    }) as [Rest, Rest];
  };
  const stand = rest("idle"), crouch = rest("crouchIdle");
  const hips = GAITS.map((gait) => {
    const values = template.lower.get(gait)?.tracks.find((t) => t.name === "pelvis.position")?.values;
    if (!values) return 0;
    let sum = 0;
    // Height is Z in the skeleton's own frame.
    for (let i = 2; i < values.length; i += 3) sum += values[i];
    return sum / (values.length / 3);
  });
  const flat = stand.map((r, i) => {
    const way = inst.bones.get(i ? "ball_r" : "ball_l")!.position.clone().applyQuaternion(r.turn);
    return r.turn.clone().premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(way.x, way.z)));
  }) as [THREE.Quaternion, THREE.Quaternion];
  const ground = GAITS.map((gait, g) => CLIP_STRIDE[g] ? grounding(inst, mixer, template.full.get(gait)!, CLIP_STRIDE[g], toe) : null);
  s = { stand, crouch, hips, flat, toe, ground };
  stances.set(template, s);
  return s;
}

/** See `Stances.ground`: a foot carries weight while it goes back under the body about as fast as the clip covers ground. */
function grounding(inst: CharacterInstance, mixer: THREE.AnimationMixer, clip: THREE.AnimationClip, stride: number, toe: number) {
  mixer.stopAllAction();
  const action = mixer.clipAction(clip).play();
  const balls = ["ball_l", "ball_r"].map((name) => inst.bones.get(name)!);
  const path = balls.map(() => [] as THREE.Vector3[]);
  for (let i = 0; i < SAMPLES; i++) {
    action.time = clip.duration * i / SAMPLES;
    mixer.update(0);
    inst.root.updateMatrixWorld(true);
    balls.forEach((ball, f) => path[f].push(ball.getWorldPosition(new THREE.Vector3())));
  }
  const at = (list: ArrayLike<number>, i: number) => list[(i + SAMPLES) % SAMPLES];
  return path.map((places) => {
    const bears = places.map((v, i) => {
      const back = (places[(i + SAMPLES - 1) % SAMPLES].z - places[(i + 1) % SAMPLES].z) * SAMPLES / 2;
      return back > stride * 0.45 && v.y < toe + 0.12 ? 1 : 0;
    });
    // The correction comes on over the few samples before a foot lands and goes over those after it leaves.
    const out = new Float32Array(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) {
      let near = 0, on = 0;
      while (near < 8 && !at(bears, i - near) && !at(bears, i + near)) near++;
      const hold = at(bears, i - near) ? i - near : i + near;
      for (let k = -3; k <= 3; k++) on += at(bears, i + k) * (4 - Math.abs(k)) / 16;
      out[i] = near < 8 ? (toe - places[(hold + SAMPLES) % SAMPLES].y) * (bears[i] ? 1 : Math.min(1, on * 1.6)) : 0;
    }
    return out;
  }) as [Float32Array, Float32Array];
}

const _t = new THREE.Vector3();
/** How far (and which way) a knee stands out from the straight line between hip and ankle. */
function bend(hip: THREE.Vector3, knee: THREE.Vector3, ankle: THREE.Vector3, out: THREE.Vector3) {
  _t.subVectors(ankle, hip);
  out.subVectors(knee, hip);
  return out.addScaledVector(_t, -out.dot(_t) / Math.max(1e-6, _t.lengthSq()));
}

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const _hips = new THREE.Vector3(), _hipsTurn = new THREE.Quaternion(), _hipsPosed = new THREE.Quaternion();
const _shift = new THREE.Vector3();
const _hip = new THREE.Vector3(), _knee = new THREE.Vector3(), _ankle = new THREE.Vector3(), _toe = new THREE.Vector3(), _bend = new THREE.Vector3();
const _thighTurn = new THREE.Quaternion(), _calfTurn = new THREE.Quaternion(), _footTurn = new THREE.Quaternion();
const _standAt = new THREE.Vector3(), _standTurn = new THREE.Quaternion(), _standBend = new THREE.Vector3();
const _at = [new THREE.Vector3(), new THREE.Vector3()], _turns = [new THREE.Quaternion(), new THREE.Quaternion()], _bends = [new THREE.Vector3(), new THREE.Vector3()];
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _identity = new THREE.Quaternion();
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _axis = new THREE.Vector3();
const _w1 = new THREE.Quaternion(), _w2 = new THREE.Quaternion(), _w3 = new THREE.Quaternion(), _wn = new THREE.Quaternion();

/** Everything about the player the skeleton follows that is not in the stride. */
export interface Bearing extends Drive { pitch: number; lean?: number }

/** What the weapon asks of the chest: turned right of the aim (rad), how freely it swings, a shot's shove (m), and turned into a blow (rad, + left). */
export interface Shoulders { stance: number; swing: number; kick: number; twist: number }

export class Posture {
  readonly footing = new Footing();
  /** Hips' yaw off the aim (rad), as drawn. */
  legYaw = 0;
  /** How far the chest is swung round by the stride (rad, + to the left). */
  chestSwing = 0;
  private readonly legs: [Leg, Leg] | null;
  private readonly rest: Stances | null;
  private readonly pelvis: THREE.Bone;
  private readonly spine: { one: THREE.Bone; two: THREE.Bone; three: THREE.Bone; neck: THREE.Bone };
  /** From the hips' parent to the body's frame. */
  private readonly base = new THREE.Matrix4();
  private readonly baseTurn = new THREE.Quaternion();
  /** The nodes whose place other parts of the rig read, parents first. */
  private readonly frames: THREE.Object3D[] = [];

  constructor(private body: THREE.Object3D, inst: CharacterInstance) {
    const bone = (name: string) => inst.bones.get(name)!;
    this.pelvis = bone("pelvis");
    this.spine = { one: bone("spine_01"), two: bone("spine_02"), three: bone("spine_03"), neck: bone("neck_01") };
    this.rest = stancesOf(inst.template);
    const leg = (s: "l" | "r"): Leg => ({
      thigh: bone(`thigh_${s}`), calf: bone(`calf_${s}`), foot: bone(`foot_${s}`), ball: bone(`ball_${s}`).position.clone(), side: s === "l" ? 1 : -1,
      drawn: new THREE.Vector3(), drawnTurn: new THREE.Quaternion(), offset: new THREE.Vector3(), offsetTurn: new THREE.Quaternion(),
    });
    this.legs = this.rest ? [leg("l"), leg("r")] : null;
    inst.root.updateMatrixWorld(true);
    // The body group is still at the origin: the hips' parent as it stands is the way into its frame.
    this.base.copy(this.pelvis.parent!.matrixWorld);
    this.base.decompose(_v, this.baseTurn, _v2);
    for (let o: THREE.Object3D = this.pelvis; o !== body; o = o.parent!) this.frames.unshift(o);
    this.frames.unshift(body);
    for (const name of ["spine_01", "spine_02", "spine_03", "neck_01", "Head", ...["l", "r"].flatMap((s) => ["clavicle", "upperarm", "lowerarm", "hand"].map((n) => `${n}_${s}`))]) {
      const b = inst.bones.get(name);
      if (b) this.frames.push(b);
    }
  }

  reset() {
    for (const leg of this.legs ?? []) { leg.offset.set(0, 0, 0); leg.offsetTurn.identity(); }
  }

  /** Poses the body over what the mixer left. `loco` has been brought up to this frame. */
  pose(dt: number, s: Bearing, loco: Locomotion, shoulders: Shoulders) {
    const hips = loco.hips;
    this.legYaw = wrapAngle(hips - s.yaw);
    // Lean and way ahead as the hips see them.
    const fx = -Math.sin(hips), fz = -Math.cos(hips), lx = -Math.cos(hips), lz = Math.sin(hips);
    const leanAhead = loco.leanX * fx + loco.leanZ * fz, leanLeft = loco.leanX * lx + loco.leanZ * lz;

    // The hips as the clips have them.
    _hips.copy(this.pelvis.position).applyMatrix4(this.base);
    _hipsTurn.copy(this.baseTurn).multiply(this.pelvis.quaternion);
    this.moveHips(loco, leanAhead, leanLeft);
    if (this.legs) this.poseLegs(dt, s, loco, this.legs, leanAhead, leanLeft, fx, fz, lx, lz);
    this.poseSpine(s, loco, shoulders, leanAhead, leanLeft);
    this.pelvis.quaternion.copy(_q.copy(this.baseTurn).invert().multiply(_hipsPosed));

    this.body.position.set(s.x + fx * _shift.z + lx * _shift.x, s.y + _shift.y, s.z + fz * _shift.z + lz * _shift.x);
    this.body.quaternion.setFromAxisAngle(Y, hips + Math.PI);
    for (const o of this.frames) refresh(o);
  }

  /** Where the hips go (`_shift`, off where the clips have them) and how they are turned (`_hipsPosed`). */
  private moveHips(loco: Locomotion, leanAhead: number, leanLeft: number) {
    const stride = loco.effort * (1 - loco.air) * (1 - loco.slide);
    const swing = -loco.wave() * (0.1 + 0.07 * loco.sprint) * stride;
    let mean = 0, on = 0;
    if (this.rest) for (let i = 0; i < loco.weights.length; i++) {
      // Only the clips that stride have a rise and fall to level out.
      if (GAITS[i] === "walk" || GAITS[i] === "jog" || GAITS[i] === "sprint" || GAITS[i] === "crouchWalk") { mean += loco.weights[i] * this.rest.hips[i]; on += loco.weights[i]; }
    }
    const level = on > 0.01 ? (mean / on - _hips.y) * (1 - loco.bounce) * on + TALLER * on * (1 - loco.crouch) * Math.min(1, loco.effort) : 0;
    const still = (1 - loco.go) * (1 - loco.air);
    // Standing about, the weight drifts from one leg to the other; stepping round, it goes over the planted foot.
    const drift = Math.sin(loco.clock * 0.9) * 0.012 + Math.sin(loco.clock * 0.37 + 1) * 0.008;
    const over = this.footing.lift(1) - this.footing.lift(0);
    _shift.set(
      (drift + over * 0.35) * still - leanLeft * HIPS_BACK,
      level - loco.dip - Math.abs(over) * 0.18 * still - loco.air * 0.01 - loco.dash * 0.03,
      -leanAhead * HIPS_BACK,
    );
    // Down over a dash the chest goes well ahead: the hips stay back under it.
    const across = loco.axis - loco.hips;
    _shift.x -= Math.sin(across) * loco.dash * 0.03;
    _shift.z -= Math.cos(across) * loco.dash * 0.03;
    _hipsPosed.setFromAxisAngle(Z, -leanLeft * 0.5 + drift * 1.2 * still).multiply(_q.setFromAxisAngle(X, leanAhead * 0.5)).multiply(_q.setFromAxisAngle(Y, swing)).multiply(_hipsTurn);
  }

  private poseLegs(dt: number, s: Bearing, loco: Locomotion, legs: [Leg, Leg], leanAhead: number, leanLeft: number, fx: number, fz: number, lx: number, lz: number) {
    const rest = this.rest!, footing = this.footing;
    if (loco.landed) footing.stand(s.x, s.z, s.yaw);
    if (!loco.moving) footing.update(dt, s.x, s.z, s.yaw, loco.turning, loco.crouch);
    // The way the feet step, off the hips.
    const across = wrapAngle(loco.axis - loco.hips), ax = Math.sin(across), az = Math.cos(across);
    const run = Math.min(1, loco.pace / 5), rise = Math.max(0, Math.min(1, loco.vy / 5)), fall = Math.max(0, Math.min(1, -loco.vy / 5));
    // In the air the leg that was in front leads.
    const leads = loco.wave() >= 0 ? 1 : -1;
    let sink = 0;
    for (let i = 0; i < 2; i++) {
      const leg = legs[i];
      // The clip's own leg.
      _hip.copy(leg.thigh.position).applyQuaternion(_hipsTurn).add(_hips);
      _thighTurn.copy(_hipsTurn).multiply(leg.thigh.quaternion);
      _knee.copy(leg.calf.position).applyQuaternion(_thighTurn).add(_hip);
      _calfTurn.copy(_thighTurn).multiply(leg.calf.quaternion);
      _ankle.copy(leg.foot.position).applyQuaternion(_calfTurn).add(_knee);
      _footTurn.copy(_calfTurn).multiply(leg.foot.quaternion);
      bend(_hip, _knee, _ankle, _bend);
      const at = _at[i], turn = _turns[i], knee = _bends[i];

      // Planted, as the body stands or steps round.
      const up = rest.stand[i], low = rest.crouch[i], foot = footing.feet[i];
      _standAt.copy(up.ankle).lerp(low.ankle, loco.crouch);
      if (loco.stopped) {
        // Stopping, each foot goes down where it was last seen.
        const c = Math.cos(loco.hips), n = Math.sin(loco.hips);
        footing.plant(i as 0 | 1, leg.drawn.x + c * _standAt.x + n * _standAt.z, leg.drawn.z - n * _standAt.x + c * _standAt.z, loco.hips);
      }
      const off = wrapAngle(foot.yaw - loco.hips);
      _q.setFromAxisAngle(Y, off);
      _standTurn.copy(up.turn).slerp(low.turn, loco.crouch).premultiply(_q);
      _standBend.copy(up.knee).lerp(low.knee, loco.crouch);
      _standBend.z += 0.03;
      _standBend.applyQuaternion(_q);
      _standAt.applyQuaternion(_q);
      const dx = foot.x - s.x, dz = foot.z - s.z;
      _standAt.x += dx * lx + dz * lz;
      _standAt.z += dx * fx + dz * fz;
      const lift = footing.lift(i as 0 | 1);
      _standAt.y += lift;
      if (lift > 0) _standTurn.premultiply(_q.setFromAxisAngle(X, lift * 3.5));

      // Striding: the clip's step made the length and height the pace asks for, along the way the body really goes.
      const stride = loco.go * (1 - loco.slide);
      if (loco.go > 0.001) {
        _toe.copy(leg.ball).applyQuaternion(_footTurn).add(_ankle);
        const settle = this.ground(loco, i), off = _toe.y + settle - rest.toe;
        const ahead = (_ankle.z - UNDER) * loco.strideScale;
        at.set(_ankle.x + ax * ahead, _ankle.y + settle - off + Math.max(0, off) * loco.heelLift, UNDER + az * ahead);
        turn.copy(_footTurn);
        if (loco.crouch > 0.001) this.crouchStep(leg, i, loco, across, at, turn);
        at.x -= leanLeft * FEET_BACK;
        at.z -= leanAhead * FEET_BACK;
        turn.premultiply(_q.setFromAxisAngle(Y, across * 0.6));
        knee.copy(_bend);
        knee.z += 0.05;
        knee.applyAxisAngle(Y, across * 0.5);
        if (loco.slide > 0.001) {
          at.lerp(_ankle, loco.slide);
          turn.slerp(_footTurn, loco.slide);
          knee.lerp(_bend, loco.slide);
        }
        const k = Math.max(stride, loco.slide);
        if (k < 1) {
          at.lerpVectors(_standAt, at, k);
          turn.slerp(_standTurn, 1 - k);
          knee.lerpVectors(_standBend, knee, k);
        }
      } else {
        at.copy(_standAt); turn.copy(_standTurn); knee.copy(_standBend);
      }

      if (loco.air > 0.001) {
        // Knees drive up on the way up; on the way down the legs reach for the ground.
        const lead = leg.side === leads ? 1 : 0;
        // A dash is one long, low lunge.
        const dash = loco.dash;
        const ahead = lead ? 0.03 + run * (0.2 + 0.12 * rise) - fall * 0.04 + dash * 0.16 : -0.07 - run * (0.2 + 0.2 * rise) + fall * 0.05 - dash * 0.42;
        const high = lead ? 0.17 + 0.24 * rise * (0.6 + 0.4 * run) - 0.05 * fall + dash * 0.08 : 0.2 + 0.14 * rise - 0.06 * fall + dash * 0.04;
        _v.set(leg.side * 0.115 + ax * ahead, high, UNDER + az * ahead);
        at.lerp(_v, loco.air);
        const point = lead ? 0.12 + 0.2 * fall - 0.2 * dash : 0.35 + 0.55 * rise * run + 0.1 * fall + 0.7 * dash;
        _q2.copy(up.turn).premultiply(_q3.setFromAxisAngle(X, point)).premultiply(_q.setFromAxisAngle(Y, across * 0.5 - (i ? -0.5 : 0.2)));
        turn.slerp(_q2, loco.air);
        knee.lerp(_v.set(leg.side * 0.05, 0, 0.3), loco.air);
      }

      if (loco.stopped || loco.jolt) {
        // What the change-over would have the foot jump by is eased away instead.
        const wx = leg.drawn.x - s.x, wz = leg.drawn.z - s.z;
        leg.offset.set(wx * lx + wz * lz, leg.drawn.y - s.y, wx * fx + wz * fz).sub(at);
        leg.offsetTurn.copy(turn).invert().premultiply(leg.drawnTurn);
      }
      const left = Math.exp(-EASE_IN * dt);
      leg.offset.multiplyScalar(left);
      leg.offsetTurn.slerp(_identity, 1 - left);
      at.add(leg.offset);
      turn.premultiply(leg.offsetTurn);

      leg.drawn.set(s.x + at.x * lx + at.z * fx, s.y + at.y, s.z + at.x * lz + at.z * fz);
      leg.drawnTurn.copy(turn);

      // Feet out of the legs' reach draw the hips down to them.
      const reach = (leg.calf.position.length() + leg.foot.position.length()) * REACH;
      _hip.copy(leg.thigh.position).applyQuaternion(_hipsPosed).add(_hips).add(_shift);
      const out = Math.min(reach * 0.9, Math.hypot(at.x - _hip.x, at.z - _hip.z));
      sink = Math.max(sink, (_hip.y - at.y - Math.sqrt(reach * reach - out * out)) * (1 - loco.air) * (1 - loco.slide) * (1 - loco.dash));
    }
    _shift.y -= Math.min(MAX_SINK, sink);
    for (let i = 0; i < 2; i++) {
      _at[i].sub(_shift);
      this.reachFoot(legs[i], _at[i], _turns[i], _bends[i]);
    }
  }

  /** How far the clips' foot is moved up or down here in the stride to stand on the ground (m). */
  private ground(loco: Locomotion, foot: number) {
    const at = loco.phase * SAMPLES, i = Math.floor(at) % SAMPLES, k = at - Math.floor(at);
    let up = 0;
    for (let g = 0; g < GAITS.length; g++) {
      const table = this.rest!.ground[g]?.[foot], w = loco.weights[g];
      if (table && w > 0) up += w * (table[i] + (table[(i + 1) % SAMPLES] - table[i]) * k);
    }
    return up;
  }

  /**
   * Crouched, the clip creeps: its feet are hardly ever off the ground and whip forward to be back on it. Moving
   * at a crouched run they step by this instead: back under the body on the ground, the heel peeling
   * off at the end, then carried over low.
   */
  private crouchStep(leg: Leg, i: number, loco: Locomotion, across: number, at: THREE.Vector3, turn: THREE.Quaternion) {
    const through = loco.phase + (i ? 0.5 : 0), t = through - Math.floor(through);
    const half = loco.stride * CROUCH_DUTY / 2;
    let ahead: number, up = 0, tip: number;
    if (t < CROUCH_DUTY) {
      const u = t / CROUCH_DUTY;
      ahead = half * (1 - 2 * u);
      tip = 0.75 * smooth((u - 0.6) / 0.4) - 0.12 * (1 - smooth(u / 0.15));
    } else {
      const u = (t - CROUCH_DUTY) / (1 - CROUCH_DUTY);
      // It leaves and lands moving with the ground, so the ends of the swing are not a jerk.
      ahead = half * (-1 + 2 * smooth(u)) - half * 0.22 * Math.sin(2 * Math.PI * u);
      up = CROUCH_LIFT * Math.sin(Math.PI * Math.pow(u, 0.85));
      tip = 0.75 * (1 - smooth(u / 0.7)) - 0.12 * smooth((u - 0.6) / 0.4);
    }
    // Played back to front, the toe lands first and the heel leaves last.
    if (loco.reverse) tip *= 0.6;
    _q2.setFromAxisAngle(X, tip).multiply(this.rest!.flat[i]);
    _toe.set(leg.side * 0.13 + Math.sin(across) * ahead, this.rest!.toe + up, CROUCH_UNDER + 0.12 + Math.cos(across) * ahead);
    _toe.sub(_v.copy(leg.ball).applyQuaternion(_q2));
    at.lerp(_toe, loco.crouch);
    turn.slerp(_q2, loco.crouch);
  }

  /** Bends a leg so its ankle is at `at` (off the hips), the knee toward `knee`, the foot turned to `turn`. */
  private reachFoot(leg: Leg, at: THREE.Vector3, turn: THREE.Quaternion, knee: THREE.Vector3) {
    _hip.copy(leg.thigh.position).applyQuaternion(_hipsPosed).add(_hips);
    const a = leg.calf.position.length(), b = leg.foot.position.length();
    const way = _v.subVectors(at, _hip);
    const d = Math.max(Math.abs(a - b) + 0.02, Math.min((a + b) * 0.995, way.length()));
    way.normalize();
    const cos = (a * a + d * d - b * b) / (2 * a * d), sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    _bend.copy(knee).addScaledVector(way, -knee.dot(way));
    if (_bend.lengthSq() < 1e-8) _bend.set(0, 0, 1).addScaledVector(way, -way.z);
    _bend.normalize();
    // Along the thigh, then from the knee down to the ankle.
    const down = _v2.copy(way).multiplyScalar(cos).addScaledVector(_bend, sin);
    _ankle.copy(way).multiplyScalar(d);
    _thighTurn.copy(_hipsPosed).multiply(leg.thigh.quaternion);
    aim(_thighTurn, leg.calf.position, down);
    _knee.copy(leg.calf.position).applyQuaternion(_thighTurn);
    _calfTurn.copy(_thighTurn).multiply(leg.calf.quaternion);
    aim(_calfTurn, leg.foot.position, _ankle.sub(_knee).normalize());
    leg.thigh.quaternion.copy(_q.copy(_hipsPosed).invert().multiply(_thighTurn));
    leg.calf.quaternion.copy(_q.copy(_thighTurn).invert().multiply(_calfTurn));
    leg.foot.quaternion.copy(_q.copy(_calfTurn).invert().multiply(turn));
  }

  private poseSpine(s: Bearing, loco: Locomotion, shoulders: Shoulders, leanAhead: number, leanLeft: number) {
    const { one, two, three, neck } = this.spine;
    // Sprinting, the whole body turns to the run; otherwise the chest stays on the aim.
    const twist = this.legYaw * (1 - loco.sprint);
    const facing = -twist;
    const stride = loco.effort * (1 - loco.air) * (1 - loco.slide);
    const swing = this.chestSwing = loco.wave(0.03) * shoulders.swing * stride + shoulders.twist;
    const stance = shoulders.stance;
    _w1.copy(_hipsTurn).multiply(one.quaternion);
    _w2.copy(_w1).multiply(two.quaternion);
    _w3.copy(_w2).multiply(three.quaternion);
    _wn.copy(_w3).multiply(neck.quaternion);
    // Long guns are shot bladed: the chest turns right so the support arm can reach the handguard
    // with a bent elbow, and the head turns back onto the aim.
    _q.setFromAxisAngle(Y, -twist * 0.6 - stance * 0.4 + swing * 0.4);
    _w1.premultiply(_q);
    _w2.premultiply(_q);
    _w3.premultiply(_q.setFromAxisAngle(Y, -twist - stance + swing));
    _wn.premultiply(_q.setFromAxisAngle(Y, -twist));

    // The run clips pitch and rock the hips with every stride, and the upper body would ride along
    // stiffly on top: the spine swings so the chest keeps a level carriage over the legs instead.
    const level = Math.max(loco.steady, loco.slide);
    if (level > 1e-3) {
      const lean = (CHEST_LEAN + loco.run) * (1 - loco.slide) - SLIDE_LEAN_BACK * loco.slide, toward = facing * (1 - loco.slide);
      _v.copy(two.position).applyQuaternion(_w1).add(_v2.copy(three.position).applyQuaternion(_w2)).add(_v2.copy(neck.position).applyQuaternion(_w3)).normalize();
      _v2.set(Math.sin(toward) * Math.sin(lean), Math.cos(lean), Math.cos(toward) * Math.sin(lean));
      _q2.setFromUnitVectors(_v, _v2);
      _q.identity().slerp(_q2, level);
      _w1.premultiply(_q); _w2.premultiply(_q); _w3.premultiply(_q); _wn.premultiply(_q);
    }
    // Leaning into a start or a turn, folding a little over a landing. The head stays up.
    const along = loco.axis - loco.hips, low = loco.dash * 0.26;
    // Straight up, the clip leans the body back off its feet: it folds over its knees instead.
    const tuck = loco.air * (1 - loco.steady) * 0.17;
    const fold = leanAhead * 0.55 + loco.dip * 0.9 + Math.cos(along) * low + tuck, side = -leanLeft * 0.55 - Math.sin(along) * low + loco.wave(0.08) * 0.025 * stride;
    _q.setFromAxisAngle(Z, side).multiply(_q2.setFromAxisAngle(X, fold));
    _w1.premultiply(_q); _w2.premultiply(_q); _w3.premultiply(_q);
    _wn.premultiply(_q.slerp(_identity, 0.75));
    // The neck takes back the lean of the run so the head keeps looking where the player aims.
    _axis.set(Math.cos(facing), 0, -Math.sin(facing));
    if (Math.abs(loco.run) > 1e-3) _wn.premultiply(_q.setFromAxisAngle(_axis, -loco.run));
    // Breathing, and a shot shoving the shoulder: both rock the chest, about the aim's side-to-side axis.
    const breath = Math.sin(loco.clock * 1.9) * 0.012 * (1 - 0.6 * Math.min(1, loco.effort));
    const aimed = -this.legYaw;
    _axis.set(Math.cos(aimed), 0, -Math.sin(aimed));
    _w3.premultiply(_q.setFromAxisAngle(_axis, -shoulders.kick * KICK_ROCK - breath));
    _wn.premultiply(_q.setFromAxisAngle(_axis, -shoulders.kick * KICK_ROCK));
    const peek = s.lean ?? 0;
    if (Math.abs(peek) > 1e-3) {
      // Peek: tilt the torso around the aim axis from the hips, matching the shared hitboxes.
      _axis.set(Math.sin(aimed), 0, Math.cos(aimed));
      _q.setFromAxisAngle(_axis, peek * LEAN_ANGLE * 0.75);
      _w1.premultiply(_q); _w2.premultiply(_q);
      _q.setFromAxisAngle(_axis, peek * LEAN_ANGLE);
      _w3.premultiply(_q); _wn.premultiply(_q);
    }
    one.quaternion.copy(_q.copy(_hipsPosed).invert().multiply(_w1));
    three.quaternion.copy(_q.copy(_w2).invert().multiply(_w3));
    neck.quaternion.copy(_q.copy(_w3).invert().multiply(_wn));
  }
}

/** 0..1 eased in and out, held at the ends. */
function smooth(u: number) {
  const k = Math.max(0, Math.min(1, u));
  return k * k * (3 - 2 * k);
}

/** Turns `turn` the short way so that `along`, in its own frame, points down `to` (unit). */
function aim(turn: THREE.Quaternion, along: THREE.Vector3, to: THREE.Vector3) {
  _t.copy(along).applyQuaternion(turn).normalize();
  turn.premultiply(_q.setFromUnitVectors(_t, to));
}
