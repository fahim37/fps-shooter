import { wrapAngle } from "./spring";

/**
 * The feet of a standing body. Each is planted where it was put down and stays there while the body
 * turns or settles over it; once it stands too far off, it steps round, one foot at a time.
 *
 * A foot's place is kept as the spot (and yaw) the body stood at to put it there: under that body's
 * stance is where the foot is.
 */
export interface Foot {
  x: number; z: number; yaw: number;
  /** 0..1 through a step, 1 planted, and what it stepped from. */
  step: number;
  fromX: number; fromZ: number; fromYaw: number;
  /** How high this step goes (m) and how long it takes (s). */
  height: number; seconds: number;
}

/** Once the aim has rested this long (s), a foot this far off (rad, or m) is squared up. */
const SETTLE_AFTER = 0.45, SETTLE_TURN = 0.3, SETTLE_SHIFT = 0.03;
/** Before that, one this many times further off steps after it at once. */
const HURRY = 2.4;
/** A foot never stands further off the aim than this (rad): past it, it is dragged. */
const MAX_OFF = 1.25;
/** Aiming slower than this (rad/s) is resting. */
const RESTING = 0.5;
/** The second foot leaves the ground once the first is this far through its step. */
const FOLLOW = 0.62;

const planted = (): Foot => ({ x: 0, z: 0, yaw: 0, step: 1, fromX: 0, fromZ: 0, fromYaw: 0, height: 0, seconds: 0.24 });

export class Footing {
  /** Left, right. */
  readonly feet: readonly [Foot, Foot] = [planted(), planted()];
  private rested = 0;

  /** Both feet under a body standing at x, z facing `yaw`. */
  stand(x: number, z: number, yaw: number) {
    for (const f of this.feet) { f.x = x; f.z = z; f.yaw = yaw; f.step = 1; }
    this.rested = SETTLE_AFTER;
  }

  /** Puts a foot down as if the body had stood at x, z, `yaw` to do so. */
  plant(foot: 0 | 1, x: number, z: number, yaw: number) {
    const f = this.feet[foot];
    f.x = x; f.z = z; f.yaw = yaw; f.step = 1;
    // A stop leaves them wherever the stride did: they step in under the body right away.
    this.rested = SETTLE_AFTER;
  }

  /** The yaw the feet stand at between them. */
  get yaw() {
    const [l, r] = this.feet;
    return l.yaw + wrapAngle(r.yaw - l.yaw) / 2;
  }

  /** `turning` is how fast the aim turns (rad/s). `low` 0..1 keeps crouched steps near the ground. */
  update(dt: number, x: number, z: number, yaw: number, turning: number, low = 0) {
    if (dt <= 0) return;
    const quick = Math.abs(turning);
    this.rested = quick < RESTING ? this.rested + dt : 0;
    for (const f of this.feet) {
      if (f.step < 1) {
        f.step = Math.min(1, f.step + dt / f.seconds);
        const k = f.step * f.step * (3 - 2 * f.step);
        f.x = f.fromX + (x - f.fromX) * k;
        f.z = f.fromZ + (z - f.fromZ) * k;
        f.yaw = f.fromYaw + wrapAngle(yaw - f.fromYaw) * k;
      }
      const off = wrapAngle(f.yaw - yaw);
      if (Math.abs(off) > MAX_OFF) f.yaw = yaw + Math.sign(off) * MAX_OFF;
    }
    const [l, r] = this.feet;
    if (Math.min(l.step, r.step) < FOLLOW) return;
    // The foot further out goes first.
    const outL = l.step < 1 ? -1 : need(l, x, z, yaw), outR = r.step < 1 ? -1 : need(r, x, z, yaw);
    const f = outL >= outR ? l : r, out = Math.max(outL, outR);
    if (out < (this.rested >= SETTLE_AFTER ? 1 : HURRY)) return;
    f.fromX = f.x; f.fromZ = f.z; f.fromYaw = f.yaw;
    f.step = 0;
    const reach = Math.hypot(x - f.x, z - f.z) + Math.abs(wrapAngle(yaw - f.yaw)) * 0.2;
    f.height = Math.min(0.1, 0.03 + reach * 0.16) * (1 - low * 0.5);
    f.seconds = Math.max(0.17, 0.27 - quick * 0.02 - (reach > 0.3 ? 0.04 : 0));
  }

  /** How high (m) a foot is through its step. */
  lift(foot: 0 | 1) {
    const f = this.feet[foot];
    return f.step < 1 ? Math.sin(Math.PI * f.step) * f.height : 0;
  }
}

/** How badly a foot wants to step: 1 is worth squaring up once the body rests. */
function need(f: Foot, x: number, z: number, yaw: number) {
  return Math.max(Math.abs(wrapAngle(yaw - f.yaw)) / SETTLE_TURN, Math.hypot(x - f.x, z - f.z) / SETTLE_SHIFT);
}
