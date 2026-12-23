/** Motion that eases the same way at any frame rate. */

/** `value` eased toward `target`, closing `rate` of the gap per second (exponentially). */
export function damp(value: number, target: number, rate: number, dt: number) {
  return target + (value - target) * Math.exp(-rate * dt);
}

/** The angle (rad) wrapped to -π..π. */
export function wrapAngle(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** A weight on a spring. Solved exactly over each step, so a slow frame ends where several quick ones do. */
export class Spring {
  value = 0;
  velocity = 0;

  /** `stiffness` is how fast it answers (rad/s); `damping` 1 settles without overshoot, less swings past. */
  constructor(private stiffness: number, private damping: number) {}

  step(target: number, dt: number) {
    if (dt <= 0) return this.value;
    const w = this.stiffness, z = this.damping, from = this.value - target, v = this.velocity;
    if (z >= 1) {
      // Critically damped.
      const decay = Math.exp(-w * dt), slope = v + w * from;
      this.value = target + (from + slope * dt) * decay;
      this.velocity = (v - w * slope * dt) * decay;
      return this.value;
    }
    const turn = w * Math.sqrt(1 - z * z), decay = Math.exp(-z * w * dt), cos = Math.cos(turn * dt), sin = Math.sin(turn * dt);
    this.value = target + decay * (from * cos + ((v + z * w * from) / turn) * sin);
    this.velocity = decay * (v * cos - ((z * w * v + w * w * from) / turn) * sin);
    return this.value;
  }

  reset() {
    this.value = this.velocity = 0;
  }
}
