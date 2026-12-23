/** How a filter treats what it is given: keeps below, around or above its frequency. */
export type Pass = "low" | "band" | "high";

/** A burst of filtered noise. Times in seconds, frequencies in Hz. */
export interface NoiseOptions {
  pass?: Pass;
  /** The filter's frequency at the start, and where it slides to with time constant `slide`. */
  from: number; to?: number; slide?: number;
  q?: number;
  attack?: number;
  /** Full level kept this long before dying away with time constant `decay`. */
  hold?: number;
  decay: number;
}

/** One way a struck part rings: frequency (Hz), level and time constant (s). */
export type Mode = readonly [freq: number, level: number, decay: number];

/** Random numbers that come out the same every time, so a sound is the same in every session and test. */
export function seeded(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A layer is followed until it has died away by this many time constants (about -60 dB). */
const TAUS = 7;

/**
 * One sound being built up in memory, a layer at a time. Plain arithmetic on samples: it needs no
 * audio context, runs once per take and leaves only a buffer to play.
 */
export class Take {
  readonly data: Float32Array<ArrayBuffer>;

  constructor(readonly rate: number, seconds: number, readonly random: () => number) {
    this.data = new Float32Array(Math.ceil(rate * seconds));
  }

  /** Around 1, off by up to `spread` either way. */
  vary(spread: number) { return 1 + (this.random() * 2 - 1) * spread; }

  between(low: number, high: number) { return low + (high - low) * this.random(); }

  /** Filtered noise. `level` is about its loudness (RMS) at the start, whatever the filter lets through. */
  noise(at: number, level: number, { pass = "band", from, to = from, slide = 1, q = 0.8, attack = 0.0005, hold = 0, decay }: NoiseOptions) {
    const { data, rate, random } = this;
    const start = Math.max(0, Math.round(at * rate)), rise = Math.max(1, attack * rate), keep = rise + hold * rate;
    const end = Math.min(data.length, Math.ceil(start + keep + decay * TAUS * rate));
    const width = pass === "band" ? (Math.PI / 2) * (from / q) : pass === "low" ? 1.1 * from : Math.max(1000, rate / 2 - from);
    const gain = level * 1.73 * Math.sqrt(rate / 2 / Math.min(width, rate / 2));
    const fall = Math.exp(-1 / (decay * rate)), glide = Math.exp(-16 / (slide * rate)), k = 1 / q, top = rate * 0.45;
    let offset = from - to, a1 = 0, a2 = 0, a3 = 0, s1 = 0, s2 = 0, env = 1;
    for (let i = start; i < end; i++) {
      const n = i - start;
      if (!(n & 15)) {
        const g = Math.tan((Math.PI * Math.min(top, to + offset)) / rate);
        a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
        offset *= glide;
      }
      const x = random() * 2 - 1, v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
      s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
      if (n > keep) env *= fall;
      data[i] += (pass === "low" ? v2 : pass === "band" ? k * v1 : x - k * v1 - v2) * gain * (n < rise ? n / rise : env);
    }
    return this;
  }

  /**
   * Air rushing past: noise in a band that climbs from `low` to `high` and falls back as it swells
   * and dies over `seconds`, loudest at `peak` (0..1 of it).
   */
  whoosh(at: number, level: number, seconds: number, low: number, high: number, q: number, peak = 0.45) {
    const { data, rate, random } = this;
    const start = Math.max(0, Math.round(at * rate)), length = Math.round(seconds * rate), end = Math.min(data.length, start + length);
    const k = 1 / q, gain = level * 1.73 * Math.sqrt(rate / Math.PI / (high / q));
    let a1 = 0, a2 = 0, a3 = 0, s1 = 0, s2 = 0, bell = 0;
    for (let i = start; i < end; i++) {
      const n = i - start;
      if (!(n & 15)) {
        const p = n / length, u = p < peak ? p / peak : (1 - p) / (1 - peak);
        bell = u * u * (3 - 2 * u);
        const g = Math.tan((Math.PI * Math.min(rate * 0.45, low * (high / low) ** bell)) / rate);
        a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
      }
      const v3 = random() * 2 - 1 - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
      s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
      data[i] += k * v1 * gain * bell * bell * bell;
    }
    return this;
  }

  /** A tone sliding from `from` to `to` Hz with time constant `slide`. */
  tone(at: number, level: number, from: number, to: number, slide: number, decay: number, attack = 0.001) {
    const { data, rate } = this;
    const start = Math.max(0, Math.round(at * rate)), rise = Math.max(1, attack * rate);
    const end = Math.min(data.length, Math.ceil(start + rise + decay * TAUS * rate));
    const fall = Math.exp(-1 / (decay * rate)), glide = Math.exp(-1 / (slide * rate)), turn = (2 * Math.PI) / rate;
    let offset = from - to, phase = 0, env = level;
    for (let i = start; i < end; i++) {
      const n = i - start;
      phase += (to + offset) * turn;
      offset *= glide;
      if (n > rise) env *= fall;
      data[i] += Math.sin(phase) * (n < rise ? (level * n) / rise : env);
    }
    return this;
  }

  /** A struck solid ringing in its own `modes`, each of them scaled by `level`. */
  ring(at: number, level: number, modes: readonly Mode[]) {
    const { data, rate } = this;
    const start = Math.max(0, Math.round(at * rate));
    for (const [freq, share, decay] of modes) {
      if (freq > rate * 0.45) continue;
      const end = Math.min(data.length, start + Math.ceil(decay * TAUS * rate));
      const r = Math.exp(-1 / (decay * rate)), w = (2 * Math.PI * freq) / rate, c = 2 * r * Math.cos(w), d = r * r;
      let y1 = 0, y2 = (-level * share * Math.sin(w)) / d;
      for (let i = start; i < end; i++) {
        const y = c * y1 - d * y2;
        y2 = y1; y1 = y;
        data[i] += y;
      }
    }
    return this;
  }

  /**
   * The pressure wave of an explosion: straight up, down through zero after `width` seconds and
   * into a shallow suction behind it (a Friedlander wave). The narrower, the sharper.
   */
  blast(at: number, level: number, width: number) {
    const { data, rate } = this;
    const start = Math.max(0, Math.round(at * rate)), end = Math.min(data.length, start + Math.ceil(width * 9 * rate));
    for (let i = start; i < end; i++) {
      const t = (i - start + 1) / rate / width;
      data[i] += level * (1 - t) * Math.exp(-t);
    }
    return this;
  }

  /**
   * `count` tiny scuffs scattered over `span` seconds, thinning out toward the end: grit under a
   * boot, cloth, chips of stone. Each is a few ms of noise somewhere between `low` and `high` Hz.
   */
  grains(at: number, level: number, span: number, count: number, low: number, high: number, decay = 0.002, q = 1.6) {
    for (let i = 0; i < count; i++) {
      const u = this.random();
      this.noise(at + span * u * u, level * this.between(0.35, 1) * (1 - 0.6 * u), { from: low * (high / low) ** this.random(), q, attack: 0.0004, decay: decay * this.vary(0.5) });
    }
    return this;
  }

  /** Another take's samples mixed in from `at`. */
  add(other: Take, at: number, level = 1) {
    const start = Math.round(at * this.rate), n = Math.min(other.data.length, this.data.length - start);
    for (let i = Math.max(0, -start); i < n; i++) this.data[start + i] += other.data[i] * level;
    return this;
  }

  peak() {
    let peak = 0;
    for (const v of this.data) if (Math.abs(v) > peak) peak = Math.abs(v);
    return peak;
  }

  /** Pushes everything so far into a soft ceiling, the way a loud sound overloads the ear and the air: denser, not taller. */
  drive(amount: number) {
    const { data } = this, k = amount / (this.peak() || 1), top = 1 / Math.tanh(amount);
    for (let i = 0; i < data.length; i++) data[i] = Math.tanh(data[i] * k) * top;
    return this;
  }

  /** Cuts what lies below `hz`: rumble no speaker plays, which would only eat headroom. */
  lowCut(hz: number) {
    const { data, rate } = this;
    const g = Math.tan((Math.PI * hz) / rate), k = 1.414, a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    let s1 = 0, s2 = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i], v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
      s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
      data[i] = x - k * v1 - v2;
    }
    return this;
  }

  /** Brings the peak to `level` and the last `fade` seconds down to silence, so the end never clicks. */
  finish(level: number, fade = 0.02) {
    const { data } = this, k = level / (this.peak() || 1), n = Math.min(data.length, Math.round(fade * this.rate));
    for (let i = 0; i < data.length; i++) data[i] *= k;
    for (let i = 0; i < n; i++) data[data.length - 1 - i] *= i / n;
    return this;
  }
}
