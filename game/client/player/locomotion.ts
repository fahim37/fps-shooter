import { SLIDE_LEG_YAW } from "../../shared/hitboxes";
import { damp, Spring, wrapAngle } from "./spring";

/**
 * How a body seen from outside carries itself over the ground: which movement clips play and where
 * in the stride they are, which way the hips point, and how the weight leans, dips and swings. All
 * of it comes from what a remote player is known by (position, aim, speed, direction, stance), and
 * none of it moves the player. posture.ts puts it on the skeleton.
 */

/** What a body is doing, as RigState has it. */
export interface Drive {
  x: number; y: number; z: number;
  yaw: number; speed: number; moveYaw: number;
  crouch: boolean; grounded: boolean; slide?: number;
  sprint: number; ads: number;
  /** Where the steps being heard are, when they are counted elsewhere: a foot down at every multiple of pi. */
  stride?: number;
}

/** The leg clips, in the order of `weights`. The moving ones all plant the left foot at phase 0 and the right at 0.5. */
export const GAITS = ["idle", "walk", "jog", "sprint", "crouchIdle", "crouchWalk", "jumpLoop", "slideLoop"] as const;
export type Gait = (typeof GAITS)[number];
const [IDLE, WALK, JOG, SPRINT, CROUCH_IDLE, CROUCH_WALK, AIR, SLIDE] = GAITS.map((_, i) => i);
/** Metres each moving clip covers in one cycle (two steps), measured from its planted toe. */
export const CLIP_STRIDE = [0, 1.39, 5.79, 6.33, 0, 1.54, 0, 0];

/**
 * Metres covered in one cycle at each speed (m/s). The clips bound along in long, floating strides;
 * a runner in kit takes shorter, quicker ones. At a run they fall in with the footsteps heard.
 */
const STRIDE: readonly (readonly [number, number])[] = [[0, 0.7], [1.4, 1.5], [3.4, 2.75], [5.75, 4.2], [8.4, 5.2], [10, 5.8]];
const CROUCH_STRIDE: readonly (readonly [number, number])[] = [[0, 0.8], [2.5, 1.75], [4, 2.3]];

/** Where in the stride the left foot comes down, forwards and backwards; the right half a stride later. */
const LANDS = 0.02, LANDS_BACK = 0.2;

/** Legs turn this far (rad) toward a sideways move; the feet step the rest of the way across. */
const MAX_LEG_YAW = 0.8;
/** Past the first of these off the aim (rad) the legs run backwards; back under the second, forwards again. */
const BACKPEDAL = 2.05, FORWARD_AGAIN = 1.75;
/** Standing, the hips follow the aim this share of the way ahead of the feet, and no further off it than this (rad). */
const HIP_LEAD = 0.4, MAX_HIP_TWIST = 0.85;
/** Moving faster than this between two frames (m/s) is a dash; further than this in one (m) is a respawn. */
const DASHING = 15, TELEPORT = 4;
/** Lean (rad) per m/s the body's speed is still ahead of where its weight is, and the most of it. */
const LEAN = 0.06, MAX_LEAN = 0.18;
/** How fast the weight catches up with the feet (1/s). */
const WEIGHT_RATE = 8;
/** Knees give this fast (m/s) for each m/s of a fall past the first, and at most this fast. */
const LANDING = 0.38, MAX_LANDING = 2.2;

const TAU = Math.PI * 2;

export class Locomotion {
  /** Share of each clip in the legs' pose; they add up to 1. */
  readonly weights: number[] = GAITS.map((g) => (g === "idle" ? 1 : 0));
  /** Where in the stride (0..1) the moving clips are. */
  phase = 0;
  /** The stride runs backwards (backpedalling). */
  reverse = false;
  /** Set on the frame the feet change over to something their last place does not lead into. */
  jolt = false;
  /** Moving on foot, 0..1: how far the stride, not a planted stance, places the feet. */
  go = 0;
  moving = false;
  /** Set on the frame a body comes to a stop, or lands: its feet are to be planted where they are, or under it. */
  stopped = false;
  landed = false;
  /** 0..1 each, eased: in the air, crouched, sprinting (the whole body turned to the run), sliding, dashing. */
  air = 0;
  crouch = 0;
  sprint = 0;
  slide = 0;
  dash = 0;
  /** 0..1: the chest is carried level over the stride instead of standing on the hips as posed. */
  steady = 0;
  /** Extra chest lean while running (rad, forward), less backwards. */
  run = 0;
  /** World yaw of the hips, and of the line the feet step along (the way back of it when `reverse`). */
  hips = 0;
  axis = 0;
  /** Metres covered in one cycle, and the clips' stride and heel lift scaled to it. */
  stride = 1.5;
  strideScale = 1;
  heelLift = 1;
  /** The foot that came down this frame: 1 left, -1 right, 0 neither. */
  step: -1 | 0 | 1 = 0;
  /** How much of the clips' rise and fall is left in the hips. */
  bounce = 1;
  /** Rising or falling (m/s), and how far the knees have given on landing (m). */
  vy = 0;
  get dip() { return this.dipping.value; }
  /** World-space lean (rad) into a start, a stop or a turn. */
  get leanX() { return this.leaningX.value; }
  get leanZ() { return this.leaningZ.value; }
  /** Ground speed the body is posed for (m/s). */
  pace = 0;
  /** How fast the aim turns (rad/s, smoothed). */
  turning = 0;
  /** Effort of the stride, 0 standing .. 1 at a run, a little more flat out. */
  effort = 0;
  /** Seconds of standing about, for breathing and shifting weight. */
  clock: number;
  private dipping = new Spring(15, 0.62);
  private leaningX = new Spring(12, 0.72);
  private leaningZ = new Spring(12, 0.72);
  /** The velocity the weight has caught up with. */
  private wx = 0;
  private wz = 0;
  private x = 0;
  private y = 0;
  private z = 0;
  private yaw = 0;
  private speed = 0;
  private falling = 0;
  private wasGrounded = true;
  private started = false;
  /** Ground really covered (m/s, smoothed), and how long it has been faster than any run (s). */
  private ox = 0;
  private oz = 0;
  private rushing = 0;
  private heard = 0;
  /** The drive a dash is posed by. */
  private readonly rush: Drive = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, moveYaw: 0, crouch: false, grounded: false, sprint: 0, ads: 0 };

  /** `seed` sets bodies breathing out of step with each other. */
  constructor(private seed = 0) {
    this.clock = seed;
  }

  /** As on a body just made, or respawned. */
  reset() {
    this.weights.fill(0);
    this.weights[IDLE] = 1;
    this.phase = this.go = this.air = this.crouch = this.sprint = this.slide = this.dash = this.steady = this.run = 0;
    this.vy = this.turning = this.effort = this.wx = this.wz = this.speed = this.pace = this.falling = this.ox = this.oz = this.rushing = 0;
    this.reverse = this.moving = this.stopped = this.landed = this.jolt = this.started = false;
    this.wasGrounded = true;
    this.clock = this.seed;
    this.dipping.reset();
    this.leaningX.reset();
    this.leaningZ.reset();
  }

  /** `stance` is the yaw (rad, world) the planted feet stand at. */
  update(dt: number, d: Drive, stance: number) {
    this.stopped = this.landed = this.jolt = false;
    this.step = 0;
    const dx = d.x - this.x, dy = d.y - this.y, dz = d.z - this.z;
    if (!this.started || Math.hypot(dx, dy, dz) > TELEPORT) {
      if (this.started) {
        // Respawned, or back in view after a while out of it: whatever it was doing it carries on with over there.
        this.hips += wrapAngle(d.yaw - this.yaw);
        this.axis += wrapAngle(d.yaw - this.yaw);
      } else {
        this.hips = this.axis = d.yaw;
        this.crouch = d.crouch ? 1 : 0;
      }
      this.started = this.landed = true;
      this.x = d.x; this.y = d.y; this.z = d.z;
      this.yaw = d.yaw;
      this.wasGrounded = d.grounded;
      if (dt <= 0) return;
    } else if (dt <= 0) return;
    else {
      this.vy = damp(this.vy, dy / dt, 30, dt);
      this.ox = damp(this.ox, dx / dt, 25, dt);
      this.oz = damp(this.oz, dz / dt, 25, dt);
      this.rushing = Math.hypot(dx, dz) / dt > DASHING ? this.rushing + dt : 0;
      const dash = this.rushing > 0.03 ? 1 : 0;
      this.dash = damp(this.dash, dash, dash ? 40 : 14, dt);
    }
    if (this.dash > 0.1) {
      // Too fast for legs, and for the speed others are told: it goes by in one leap the way it flies.
      const r = this.rush;
      r.x = d.x; r.y = d.y; r.z = d.z; r.yaw = d.yaw;
      r.speed = Math.min(9, Math.hypot(this.ox, this.oz));
      r.moveYaw = Math.atan2(-this.ox, -this.oz);
      r.grounded = this.rushing <= 0 && d.grounded;
      d = r;
    }
    this.pace = d.speed;
    const turned = wrapAngle(d.yaw - this.yaw);
    this.x = d.x; this.y = d.y; this.z = d.z; this.yaw = d.yaw;
    this.turning = damp(this.turning, turned / dt, 22, dt);
    this.clock += dt;

    const slowing = d.speed < this.speed - 4 * dt;
    const wasMoving = this.moving;
    const sliding = d.grounded && (d.slide ?? 0) > 0.5;
    // A body braking hard is stopping: its feet go down where they are and the weight settles over them.
    if (!d.grounded) this.moving = d.speed > 0.8;
    else if (this.moving) this.moving = d.speed > 0.35 && !(slowing && d.speed < 1.7);
    else this.moving = d.speed > 0.55 && (!slowing || d.speed > 3);
    this.speed = d.speed;

    if (this.wasGrounded && !d.grounded) this.falling = 0;
    if (!d.grounded) this.falling = Math.min(this.falling, this.vy);
    if (!this.wasGrounded && d.grounded) {
      this.landed = true;
      this.dipping.velocity += Math.min(MAX_LANDING, Math.max(0, -this.falling - 1) * LANDING);
      this.go = this.moving ? 1 : 0;
      this.falling = 0;
    } else if (wasMoving && !this.moving && d.grounded) {
      this.stopped = !this.landed;
      this.go = 0;
    }
    this.wasGrounded = d.grounded;
    this.dipping.step(0, dt);

    // Which way the stride goes. A backpedal plays it backwards, the hips squared up to the way back.
    if (this.moving) {
      const off = Math.abs(wrapAngle(d.moveYaw - d.yaw));
      const reverse = !sliding && off > (this.reverse && wasMoving ? FORWARD_AGAIN : BACKPEDAL);
      const axis = d.moveYaw + (reverse ? Math.PI : 0);
      // Straight back the other way, or over into a backpedal, the feet are suddenly wanted somewhere else.
      this.jolt = wasMoving && !this.landed && (reverse !== this.reverse || Math.abs(wrapAngle(axis - this.axis)) > 0.4);
      this.reverse = reverse;
      this.axis = axis;
      // The first step is taken by the leg behind, or in front when stepping back.
      if (!wasMoving && this.go < 0.05) this.phase = reverse ? 0.94 : wrapAngle(this.axis - d.yaw) > 0.6 ? 0.58 : 0.08;
    }
    const rel = wrapAngle(this.axis - d.yaw);
    const sprinting = this.moving && !sliding && !d.crouch && !this.reverse && d.sprint * (1 - d.ads) > 0.5;
    this.sprint = damp(this.sprint, sprinting ? 1 : 0, 7, dt);
    this.slide = damp(this.slide, sliding ? 1 : 0, 14, dt);
    this.crouch = damp(this.crouch, d.crouch ? 1 : 0, 11, dt);
    this.air = damp(this.air, d.grounded ? 0 : 1, d.grounded ? 22 : 13, dt);
    this.steady = damp(this.steady, this.moving && !d.crouch ? 1 : 0, 7, dt);
    this.go = damp(this.go, this.moving ? 1 : 0, 13, dt);

    // The hips turn with the aim while striding; standing, they wait over the feet and lead them round.
    if (this.moving) {
      const most = sliding ? SLIDE_LEG_YAW : MAX_LEG_YAW + (Math.PI / 2 - MAX_LEG_YAW) * this.sprint;
      const target = d.yaw + Math.max(-most, Math.min(most, rel));
      this.hips += turned;
      this.hips += wrapAngle(target - this.hips) * (1 - Math.exp(-9 * dt));
    } else {
      // Feet just put under the body stand as it does.
      if (this.landed) stance = d.yaw;
      const lead = wrapAngle(d.yaw - stance);
      this.hips += turned * HIP_LEAD;
      this.hips += wrapAngle(stance + lead * HIP_LEAD - this.hips) * (1 - Math.exp(-12 * dt));
      const off = wrapAngle(this.hips - d.yaw);
      if (Math.abs(off) > MAX_HIP_TWIST) this.hips = d.yaw + Math.sign(off) * MAX_HIP_TWIST;
    }

    // Clips: by speed on foot, so a change of pace is a change of stride and not a cut between two.
    let a = IDLE, b = IDLE, k = 0;
    if (!d.grounded) a = b = AIR;
    else if (sliding) a = b = SLIDE;
    else if (d.crouch) a = b = this.moving ? CROUCH_WALK : CROUCH_IDLE;
    else if (this.moving) {
      const v = d.speed;
      if (sprinting || v > 7 && !this.reverse) { a = JOG; b = SPRINT; k = sprinting ? 1 : ramp(v, 7, 8); }
      else { a = WALK; b = JOG; k = ramp(v, 1.4, 4.4); }
    }
    const mix = 1 - Math.exp(-(sliding || this.weights[SLIDE] > 0.05 ? 16 : 11) * dt);
    let stride = 0, moving = 0;
    for (let i = 0; i < this.weights.length; i++) {
      const target = (i === a ? 1 - k : 0) + (i === b ? k : 0);
      const blended = this.weights[i] + (target - this.weights[i]) * mix;
      // Three samples every track of a clip with any weight at all: the fade has to end.
      const w = this.weights[i] = Math.abs(blended - target) < 0.002 ? target : blended;
      if (CLIP_STRIDE[i]) { stride += w * CLIP_STRIDE[i]; moving += w; }
    }

    // The stride: as long as the pace asks for, sideways and backwards ones shorter.
    if (this.moving && !sliding) {
      const across = Math.abs(wrapAngle(this.axis - this.hips));
      const upright = lookup(STRIDE, d.speed), low = lookup(CROUCH_STRIDE, d.speed);
      let length = upright + (low - upright) * this.crouch;
      length *= (1 - 0.16 * Math.min(1, across / 0.8)) * (this.reverse ? 0.84 : 1);
      const lands = this.reverse ? LANDS_BACK : LANDS;
      // The player's own steps are counted by what they hear of them: the feet keep to that.
      const steps = d.stride !== undefined && !d.crouch ? (d.stride - this.heard) / Math.PI : 0;
      const along = steps > 0 && steps < 1;
      if (along) length = Math.max(length * 0.75, Math.min(length * 1.4, (2 * d.speed * dt) / steps));
      this.stride = damp(this.stride, length, 14, dt);
      if (d.grounded) {
        const before = this.phase;
        let on = (dt * d.speed) / this.stride;
        if (along) {
          const wanted = this.reverse ? lands - d.stride! / (2 * Math.PI) : d.stride! / (2 * Math.PI) + lands;
          // Either foot will do.
          const off = fract((wanted - before) * 2 + 0.5) / 2 - 0.25;
          on += (this.reverse ? -off : off) * (1 - Math.exp(-7 * dt));
        }
        this.phase = fract(before + (this.reverse ? -on : on));
        if (this.go > 0.4 && on > 0) {
          if (crossed(before, on, lands, this.reverse)) this.step = 1;
          else if (crossed(before, on, lands + 0.5, this.reverse)) this.step = -1;
        }
      }
      if (moving > 0.01) this.strideScale = this.stride / (stride / moving);
      const heels = (0.42 + 0.4 * ramp(d.speed, 3, 7)) * (this.reverse ? 0.7 : 1);
      this.heelLift = damp(this.heelLift, heels + (1 - heels) * this.crouch * 0.6, 10, dt);
    }
    this.heard = d.stride ?? 0;
    const effort = this.moving && d.grounded && !sliding ? Math.min(1.25, d.speed / 6.4) * (d.crouch ? 0.8 : 1) : 0;
    this.effort = damp(this.effort, effort, 9, dt);
    const level = 0.42 + 0.14 * this.sprint;
    this.bounce = damp(this.bounce, d.ads > 0.5 ? level * 0.7 : level, 8, dt);
    const lean = this.moving && !d.crouch && d.speed > 2.6 ? (0.1 + 0.07 * (sprinting ? 1 : 0)) * (this.reverse ? -0.4 : 1) : 0;
    this.run = damp(this.run, lean, 6, dt);

    // The weight lags behind what the feet do, and leans the body the way it is being pushed.
    const vx = -Math.sin(d.moveYaw) * d.speed, vz = -Math.cos(d.moveYaw) * d.speed;
    const inAir = d.grounded ? 1 : 0.3;
    if (d.speed < 14) {
      this.wx = damp(this.wx, vx, WEIGHT_RATE, dt);
      this.wz = damp(this.wz, vz, WEIGHT_RATE, dt);
    }
    let lx = d.speed < 14 ? (vx - this.wx) * LEAN * inAir : 0, lz = d.speed < 14 ? (vz - this.wz) * LEAN * inAir : 0;
    if (this.rushing > 0) { lx = vx; lz = vz; }
    const l = Math.hypot(lx, lz);
    if (l > MAX_LEAN) { lx *= MAX_LEAN / l; lz *= MAX_LEAN / l; }
    this.leaningX.step(lx * (1 - this.slide), dt);
    this.leaningZ.step(lz * (1 - this.slide), dt);
  }

  /** The stride as a wave: 1 with the left foot out in front, -1 with the right. `late` shifts it along (cycles). */
  wave(late = 0) {
    return Math.cos(TAU * (this.phase - late));
  }

  /** Twice a stride: 1 as each foot takes the weight, -1 between. */
  footfall(late = 0) {
    return Math.cos(2 * TAU * (this.phase - 0.1 - late));
  }
}

/** 0 at `from` and below, 1 at `to` and above. */
function ramp(v: number, from: number, to: number) {
  return Math.max(0, Math.min(1, (v - from) / (to - from)));
}

/** Whether a stride at `from`, taken `on` further (or back, in `reverse`), passes `mark`. */
function crossed(from: number, on: number, mark: number, reverse: boolean) {
  return fract(reverse ? from - mark : mark - from) < on;
}

function fract(v: number) {
  return v - Math.floor(v);
}

function lookup(table: readonly (readonly [number, number])[], v: number) {
  let i = 0;
  while (i < table.length - 2 && v > table[i + 1][0]) i++;
  const [x0, y0] = table[i], [x1, y1] = table[i + 1];
  return y0 + (y1 - y0) * Math.max(0, Math.min(1, (v - x0) / (x1 - x0)));
}
