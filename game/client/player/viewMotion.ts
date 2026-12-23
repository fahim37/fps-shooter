import * as THREE from "three";

/**
 * How the first-person arms carry their weight: a small simulation, not a loop. The weapon hangs on
 * springs in front of the eye, so it trails a turn, swings past it and settles, is thrown about by
 * starting, stopping, jumping and landing, rides the legs' stride step by step, and never quite
 * stands still. Looks only: nothing here moves the aim, and with the sights up it all but stops.
 */
export interface ViewMotionInput {
  view: THREE.Quaternion;
  yaw: number;
  speed: number;
  /** World yaw of the way the player is moving. */
  moveYaw: number;
  grounded: boolean;
  /** Steps walked so far, in half turns (rad): a foot comes down at every multiple of pi. */
  stride: number;
  sprint: number;
  crouch: boolean;
  ads: number;
  /** 0..1 how freely the arms swing with the stride: one-handed blades the most. */
  swing: number;
}

/** A damped spring, advanced exactly: the same motion at any frame rate. */
export class Spring {
  x = 0;
  v = 0;
  step(target: number, stiffness: number, damping: number, dt: number) {
    const z = Math.min(damping, 0.99), wd = stiffness * Math.sqrt(1 - z * z);
    const e = Math.exp(-z * stiffness * dt), c = Math.cos(wd * dt), s = Math.sin(wd * dt), from = this.x - target;
    this.x = target + e * (from * c + ((this.v + z * stiffness * from) / wd) * s);
    this.v = e * (this.v * c - ((z * stiffness * this.v + stiffness * stiffness * from) / wd) * s);
    return this.x;
  }
  rest(x = 0) { this.x = x; this.v = 0; }
}

/** The hold: how quickly it brings the weapon back (rad/s) and how much of the swing it lets through (1: none past the middle). */
const HOLD = { place: 13, placeDamping: 0.56, turn: 12, turnDamping: 0.5 };
/** Turning (rad/s) drags the weapon this far behind: radians, and metres, for each. */
const TRAIL_YAW = 0.017, TRAIL_PITCH = 0.013, BANK = 0.013, TRAIL_PLACE = 0.0018;
/** What a change of speed (m/s) knocks into the arms: metres and radians a second. */
const SHOVE = 0.045, SHOVE_PITCH = 0.16, SHOVE_ROLL = 0.13;
/** Coming down off a jump. */
const LANDING = 0.3, LANDING_PITCH = 1.15;

const clamp = (v: number, most: number) => Math.max(-most, Math.min(most, v));
const _turn = new THREE.Quaternion();

export class ViewMotion {
  /** Added to the weapon's place (m) and turn (rad: pitch, yaw, roll) in view space. */
  readonly place = new THREE.Vector3();
  readonly turn = new THREE.Vector3();
  /** 0..1 how far into a run the arms have gone. */
  run = 0;
  /** The same for a free left hand, which swings against the right as arms do. */
  readonly left = new THREE.Vector3();
  private px = new Spring(); private py = new Spring(); private pz = new Spring();
  private rx = new Spring(); private ry = new Spring(); private rz = new Spring();
  private stepping = new Spring(); private running = new Spring();
  private lastView = new THREE.Quaternion();
  private ahead = 0; private across = 0;
  private air = 0;
  private clock = 0;
  private fresh = true;

  reset() {
    this.fresh = true;
    for (const s of [this.px, this.py, this.pz, this.rx, this.ry, this.rz, this.stepping, this.running]) s.rest();
    this.place.set(0, 0, 0); this.turn.set(0, 0, 0); this.left.set(0, 0, 0);
    this.air = this.run = 0;
  }

  update(dt: number, s: ViewMotionInput) {
    if (dt <= 0) return;
    const off = s.moveYaw - s.yaw;
    const ahead = s.speed * Math.cos(off), across = -s.speed * Math.sin(off);
    if (this.fresh) { this.lastView.copy(s.view); this.ahead = ahead; this.across = across; this.fresh = false; }
    const hip = 1 - 0.92 * s.ads;

    // How fast the view is turning, about its own axes: up, left and over.
    _turn.copy(this.lastView).invert().multiply(s.view);
    this.lastView.copy(s.view);
    const way = _turn.w < 0 ? -2 : 2;
    const up = clamp((_turn.x * way) / dt, 9), left = clamp((_turn.y * way) / dt, 9);

    // Knocks: a change of speed, leaving the ground and coming back to it.
    const faster = clamp(ahead - this.ahead, 7), sideways = clamp(across - this.across, 7);
    this.ahead = ahead; this.across = across;
    this.pz.v += faster * SHOVE * hip; this.rx.v += faster * SHOVE_PITCH * hip;
    this.px.v -= sideways * SHOVE * hip; this.rz.v += sideways * SHOVE_ROLL * hip;
    if (s.grounded) {
      if (this.air > 0.08) {
        const hard = Math.min(1, this.air / 0.55) * hip;
        this.py.v -= LANDING * hard; this.rx.v -= LANDING_PITCH * hard;
        this.rz.v += 0.35 * hard;
      }
      this.air = 0;
    } else {
      if (this.air === 0) { this.py.v -= 0.12 * hip; this.rx.v += 0.4 * hip; }
      this.air += dt;
    }

    this.px.step((clamp(left * TRAIL_PLACE, 0.012) - across * 0.0011) * hip, HOLD.place, HOLD.placeDamping, dt);
    this.py.step((clamp(-up * TRAIL_PLACE, 0.012) + (s.grounded ? 0 : 0.006)) * hip, HOLD.place, HOLD.placeDamping, dt);
    this.pz.step(0, HOLD.place, HOLD.placeDamping, dt);
    this.rx.step(clamp(-up * TRAIL_PITCH, 0.09) * hip, HOLD.turn, HOLD.turnDamping, dt);
    this.ry.step(clamp(-left * TRAIL_YAW, 0.13) * hip, HOLD.turn, HOLD.turnDamping, dt);
    this.rz.step((clamp(left * BANK, 0.09) - across * 0.005) * hip, HOLD.turn, HOLD.turnDamping, dt);

    // The stride: the weight drops onto each foot as it lands and rises over it, and the arms swing across.
    const walk = this.stepping.step(s.grounded ? Math.min(1, s.speed / 6) * (s.crouch ? 0.75 : 1) : 0, 9, 0.95, dt) * hip;
    const run = this.running.step(s.sprint * (s.grounded ? 1 : 0.3), 9, 0.9, dt) * hip;
    this.run = Math.max(0, run);
    const f = s.stride, once = Math.sin(f), lag = Math.sin(f - 0.35), twice = Math.cos(2 * f), after = Math.cos(2 * f - 0.6);
    const free = 1 + s.swing * 1.2;
    const wide = walk * (1 + run * 1.3) * free;
    this.place.set(this.px.x + once * 0.0068 * wide, this.py.x - (0.5 + 0.5 * twice) * 0.0085 * walk * (1 + run * 1.2), this.pz.x + after * 0.0032 * wide + lag * 0.02 * run * s.swing);
    this.turn.set(this.rx.x + after * 0.0085 * wide + once * 0.05 * run * s.swing, this.ry.x + lag * 0.0095 * wide, this.rz.x + lag * 0.0135 * wide);
    this.left.set(-once * 0.008 * wide, -(0.5 + 0.5 * Math.cos(2 * f + 0.4)) * 0.011 * walk * (1 + run), -lag * 0.028 * walk * (1 + run * 1.6));

    // Breathing, and the slow drift of arms held up.
    this.clock += dt;
    const still = (1 - walk) * hip, t = this.clock;
    this.place.y += Math.sin(t * 1.65) * 0.002 * still;
    this.place.x += Math.sin(t * 0.73 + 1) * 0.0012 * still;
    this.turn.x += Math.sin(t * 1.65 + 0.7) * 0.004 * still;
    this.turn.z += Math.sin(t * 0.91) * 0.0035 * still;
    this.left.y += Math.sin(t * 1.65 - 0.5) * 0.0025 * still;
    this.left.x += Math.sin(t * 0.8) * 0.0015 * still;
  }
}

/** How stiffly an elbow follows its hand (rad/s), how much it overshoots, and how far behind it may be (rad at the wrist). */
const ELBOW = { stiffness: 24, damping: 0.6, behind: 0.5 };

/**
 * An elbow with weight: the hand goes first and the arm comes after it, so a flick or a gun's kick
 * bends the wrist before it moves the arm. Works in view space.
 */
export class ElbowLag {
  private at = [new Spring(), new Spring(), new Spring()];
  private fresh = true;
  reset() { this.fresh = true; }

  /** Moves `elbow` (where the arm would be if it weighed nothing) to where it has got to. */
  follow(elbow: THREE.Vector3, wrist: THREE.Vector3, dt: number) {
    const [x, y, z] = this.at;
    if (this.fresh || Math.hypot(x.x - elbow.x, y.x - elbow.y, z.x - elbow.z) > 0.4) {
      x.rest(elbow.x); y.rest(elbow.y); z.rest(elbow.z);
      this.fresh = false;
      return;
    }
    x.step(elbow.x, ELBOW.stiffness, ELBOW.damping, dt); y.step(elbow.y, ELBOW.stiffness, ELBOW.damping, dt); z.step(elbow.z, ELBOW.stiffness, ELBOW.damping, dt);
    _want.subVectors(elbow, wrist);
    const length = _want.length();
    _want.divideScalar(length);
    _is.set(x.x, y.x, z.x).sub(wrist).normalize();
    const angle = _want.angleTo(_is);
    if (angle > ELBOW.behind) _is.lerpVectors(_want, _is, ELBOW.behind / angle).normalize();
    elbow.copy(wrist).addScaledVector(_is, length);
  }
}
const _want = new THREE.Vector3(), _is = new THREE.Vector3();

/** Seconds of quiet before the support hand shifts its grip, and between one shift and the next. */
const FIDGET_AFTER = 4.5, FIDGET_EVERY = 7.5, FIDGET_FOR = 0.85;

/** Fingers that are never quite still: a slow shifting of the grip, and now and then a finger-by-finger re-seat. */
export class RestlessFingers {
  readonly right = [0, 0, 0, 0, 0];
  readonly left = [0, 0, 0, 0, 0];
  private quiet = 0;
  private clock = 0;

  update(dt: number, busy: boolean) {
    this.clock += dt;
    this.quiet = busy ? 0 : this.quiet + dt;
    const since = this.quiet - FIDGET_AFTER, turn = since < 0 ? -1 : since % FIDGET_EVERY;
    const hand = Math.floor(since / FIDGET_EVERY) % 2 ? this.right : this.left;
    for (let i = 0; i < 5; i++) {
      const shift = 0.012 + 0.012 * Math.sin(this.clock * (0.5 + i * 0.07) + i * 1.9);
      this.right[i] = i === 1 ? 0 : shift;
      this.left[i] = shift;
      // The little finger lifts first, the index last; the trigger finger and thumb of the right stay put.
      const u = (turn - (4 - i) * 0.085) / (FIDGET_FOR - 0.35);
      if (turn >= 0 && u > 0 && u < 1 && !(hand === this.right && i < 2)) hand[i] += Math.sin(Math.PI * u) ** 2 * (i === 0 ? 0.12 : 0.3);
    }
  }
}
