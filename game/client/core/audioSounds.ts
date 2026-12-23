import type { GunId } from "../../shared/weapons";
import { seeded, Take, type Mode } from "./audioSynth";

/**
 * How each gun sounds, as the layers a real shot is made of. Levels are relative within a gun (the
 * finished sound is brought to one peak), times in seconds, frequencies in Hz.
 */
interface Report {
  seconds: number;
  /** The muzzle's pressure wave: level and width. Narrow snaps, wide booms. */
  blast: [level: number, width: number];
  /** The bright rip at the very front: level, lowest frequency and how fast it goes. */
  crack: [level: number, hz: number, decay: number];
  /** Burning gas: broad noise closing down from `from` to `to` Hz. */
  body: [level: number, from: number, to: number, slide: number, decay: number];
  /** The gun's own voice: bands that stand out of the body. */
  bark: [level: number, hz: number, q: number, decay: number][];
  /** The shove in the chest: a low tone falling from `from` to `to` Hz. */
  punch: [level: number, from: number, to: number, slide: number, decay: number];
  /** The shot thrown back by the ground a moment later: when, and how loud. */
  ground: [at: number, level: number];
  /** How hard the body overloads (higher is denser), and how far the front stands above it. */
  drive: number; snap: number;
  /** The echo off walls and the open ground: seconds, brightness (Hz), how long it rolls and how far apart the walls are. */
  tail: { seconds: number; bright: number; decay: number; spread: number };
}

const REPORTS: Record<GunId, Report> = {
  // 5.56 out of a rifle: a hard, bright snap with a tight body under it.
  ar: {
    seconds: 0.36, blast: [1, 0.00042], crack: [0.5, 2400, 0.0065], body: [0.6, 7500, 700, 0.022, 0.034],
    bark: [[0.42, 620, 1.6, 0.04], [0.3, 1750, 1.8, 0.022]], punch: [0.62, 165, 66, 0.022, 0.042], ground: [0.0031, 0.5], drive: 2.6, snap: 1.6,
    tail: { seconds: 1.35, bright: 2600, decay: 0.24, spread: 1 },
  },
  // Suppressed .300: no crack, a thick "thup" with gas hissing after it, and the bolt louder than on any other gun.
  smg: {
    seconds: 0.26, blast: [0.6, 0.0009], crack: [0.2, 3400, 0.012], body: [0.62, 3800, 480, 0.016, 0.023],
    bark: [[0.55, 430, 1.5, 0.03], [0.32, 980, 1.7, 0.022]], punch: [0.62, 150, 74, 0.018, 0.029], ground: [0.0042, 0.3], drive: 2, snap: 1.25,
    tail: { seconds: 0.95, bright: 1700, decay: 0.16, spread: 0.8 },
  },
  // Twelve-gauge: wide and low, a slab of noise that takes its time closing.
  shotgun: {
    seconds: 0.62, blast: [1, 0.0011], crack: [0.42, 1700, 0.011], body: [0.8, 5200, 300, 0.05, 0.075],
    bark: [[0.5, 310, 1.3, 0.085], [0.32, 820, 1.4, 0.05]], punch: [0.85, 130, 52, 0.035, 0.078], ground: [0.0046, 0.6], drive: 3.2, snap: 1.5,
    tail: { seconds: 1.9, bright: 2000, decay: 0.36, spread: 1.15 },
  },
  // A big rifle: the sharpest crack of all, then a blast that rolls on under it.
  sniper: {
    seconds: 0.85, blast: [1.15, 0.0006], crack: [0.72, 2300, 0.009], body: [0.8, 8000, 240, 0.06, 0.095],
    bark: [[0.5, 260, 1.2, 0.12], [0.34, 1150, 1.6, 0.045]], punch: [0.95, 115, 43, 0.045, 0.11], ground: [0.0072, 0.7], drive: 3.4, snap: 1.8,
    tail: { seconds: 2.6, bright: 2500, decay: 0.55, spread: 1.45 },
  },
  // A big-bore revolver: a flat, mid-heavy bark with nothing mechanical after it.
  pistol: {
    seconds: 0.5, blast: [1, 0.0007], crack: [0.5, 2100, 0.008], body: [0.66, 6200, 420, 0.032, 0.05],
    bark: [[0.62, 470, 1.6, 0.06], [0.42, 1120, 1.7, 0.036]], punch: [0.75, 145, 55, 0.028, 0.075], ground: [0.0038, 0.6], drive: 3, snap: 1.8,
    tail: { seconds: 1.6, bright: 2300, decay: 0.3, spread: 1.05 },
  },
};

/** A shot at the muzzle. `own` is heard over the stock: its bolt runs back and home. */
function report(gun: GunId, own: boolean, make: Maker) {
  const v = REPORTS[gun], t = make(v.seconds), k = () => t.vary(0.07);
  t.noise(0, v.body[0], { pass: "low", from: v.body[1] * k(), to: v.body[2] * k(), slide: v.body[3], q: 0.7, attack: 0.0006, hold: 0.002, decay: v.body[4] * k() });
  for (const [level, hz, q, decay] of v.bark) t.noise(0.0004, level * k(), { from: hz * k(), q, attack: 0.001, decay: decay * k() });
  t.tone(0, v.punch[0] * (own ? 1 : 0.8), v.punch[1] * k(), v.punch[2] * k(), v.punch[3], v.punch[4], 0.0015);
  // The body overloads; the wave front and the crack stand clear of it, which is what makes a shot snap.
  t.drive(v.drive);
  const snap = 1 / v.snap;
  for (let i = 0; i < t.data.length; i++) t.data[i] *= snap;
  t.blast(0, v.blast[0], v.blast[1] * k());
  t.blast(v.ground[0] * k(), v.blast[0] * v.ground[1], v.blast[1] * 1.7);
  t.noise(0, v.crack[0] * k(), { pass: "high", from: v.crack[1] * k(), attack: 0.0002, decay: v.crack[2] * k() });
  if (gun === "smg") t.noise(0.006, 0.05, { from: 4600, to: 3000, slide: 0.05, q: 0.7, attack: 0.012, decay: 0.03 });
  if (gun === "ar" || gun === "smg") {
    // The bolt carrier hitting the back of its travel, then slamming home on the next round.
    const level = (gun === "smg" ? 0.2 : 0.13) * (own ? 1 : 0.4), [back, home] = gun === "smg" ? [0.021, 0.047] : [0.03, 0.066];
    steel(t, back * k(), level * 0.75, 1850, 210, 0.012);
    steel(t, home * k(), level, 2500, 260, 0.014);
  } else if (own && gun === "sniper") {
    // The receiver sings for a moment after a round this size.
    t.ring(0.012, 0.028, [[1130 * k(), 1, 0.07], [2740, 0.6, 0.05], [4310, 0.4, 0.03]]);
  }
  return t.lowCut(34);
}

/**
 * What the place answers: a few distinct slaps off walls, each duller than the last, and the open
 * ground rolling under them. Each ear hears its own, which is what makes it sound outdoors. `far`
 * is a shot from down the street: the report itself arrives smeared and dull, inside its echo.
 */
function echo(gun: GunId, far: boolean, make: Maker, random: () => number): [Take, Take] {
  const { tail } = REPORTS[gun], { spread } = tail, bright = tail.bright * (far ? 0.68 : 1);
  const seconds = tail.seconds * (far ? 1.2 : 1), decay = tail.decay * (far ? 1.3 : 1), roll = far ? 0.55 : 0.34;
  const slaps = [0.045, 0.088, 0.15, 0.235, 0.36].map((at) => at * spread * (0.88 + 0.24 * random()));
  const low = REPORTS[gun].punch[2];
  return [0, 1].map((ear) => {
    const t = make(seconds);
    slaps.forEach((at, i) => t.noise(at * (1 + (ear ? 0.04 : -0.04) * (i % 2 ? -1 : 1)), 0.75 * 0.72 ** i * t.vary(0.25),
      { pass: "low", from: bright * 0.84 ** i, to: 260, slide: 0.05, q: 0.6, attack: 0.004 + 0.004 * i, decay: 0.034 + 0.012 * i }));
    t.noise(0.012, roll, { pass: "low", from: bright * 0.75, to: 190, slide: decay * 0.9, q: 0.55, attack: 0.03, decay });
    if (far) {
      t.noise(0, 0.85, { pass: "low", from: bright, to: 240, slide: 0.05, q: 0.6, attack: 0.005, decay: 0.045 + decay * 0.1 });
      t.tone(0, 0.5, low * 2.1, low * 1.2, 0.04, 0.06 + decay * 0.14, 0.006);
    }
    return t.lowCut(48);
  }) as [Take, Take];
}

/** Steel parts meeting: a tick, a few clashing overtones and the knock it sends through the gun. */
function steel(t: Take, at: number, level: number, ring: number, thud: number, decay: number, bright = 1) {
  const k = () => t.vary(0.045), modes: Mode[] = [[1, 0.5, 1], [1.58, 0.42, 0.75], [2.31, 0.34 * bright, 0.55], [3.17, 0.22 * bright, 0.4]]
    .map(([ratio, share, d]) => [ring * ratio * k(), share, decay * d * k()]);
  t.noise(at, level * 0.55 * bright, { pass: "high", from: 3800, attack: 0.0002, decay: 0.0013 });
  t.noise(at, level * 0.6, { from: ring * 0.55 * k(), q: 1.3, attack: 0.0004, decay: 0.0055 });
  t.ring(at, level * 0.55, modes);
  t.noise(at, level * 0.45, { pass: "low", from: thud * 3.2 * k(), to: thud, slide: 0.01, attack: 0.001, decay: 0.011 });
  t.tone(at, level * 0.36, thud * 1.35 * k(), thud * k(), 0.008, 0.011, 0.0012);
}

/** Metal or polymer sliding on metal, pressed harder toward the end. */
function slide(t: Take, from: number, to: number, level: number, low: number, high: number) {
  const span = to - from;
  t.whoosh(from, level, span * 1.12, low, high, 1.1, 0.8);
  t.grains(from, level * 0.9, span, Math.round(span * 160), low, high * 1.6, 0.0016);
}

/** Cloth and sling moving. */
function cloth(t: Take, at: number, level: number, span: number) {
  t.whoosh(at, level, span, 420, 1500, 0.7, 0.4);
  t.grains(at, level * 0.7, span, Math.round(span * 140), 700, 3200, 0.004, 0.9);
}

/** A blade's two hollow handles or its latch: hard, thin steel that rings bright and stops at once. */
function handle(t: Take, at: number, level: number, pitch: number, decay: number) {
  const k = () => t.vary(0.05);
  t.noise(at, level * 0.7, { pass: "high", from: 5200, attack: 0.0001, decay: 0.0011 });
  t.noise(at, level * 0.75, { from: pitch * 0.42 * k(), q: 2.2, attack: 0.0003, decay: 0.006 });
  t.ring(at, level * 0.5, [[pitch * k(), 0.55, decay], [pitch * 1.53 * k(), 0.5, decay * 0.8], [pitch * 2.27 * k(), 0.36, decay * 0.55], [pitch * 3.05 * k(), 0.2, decay * 0.4]]);
}

/** The blow of a blade in a body: a dense smack through cloth, the edge's short rip and something wet giving way. */
function flesh(t: Take, at: number, level: number, weight: number) {
  const k = () => t.vary(0.08);
  t.noise(at, level * 0.7, { from: 3400 * k(), to: 1100, slide: 0.012, q: 0.9, attack: 0.0008, decay: 0.014 });
  t.noise(at, level, { pass: "low", from: 1500 * k(), to: 240, slide: 0.016, q: 0.8, attack: 0.0015, hold: 0.004, decay: 0.026 * weight });
  t.noise(at + 0.002, level * 0.5, { from: 640 * k(), q: 1.4, attack: 0.002, decay: 0.03 });
  t.tone(at, level * 0.8, 185 * k(), 82 / Math.sqrt(weight), 0.016, 0.022 * weight, 0.002);
  // Wet: a handful of tiny drops, each a blip sliding up as it closes.
  for (let i = 0; i < 7; i++) {
    const from = t.between(480, 1100);
    t.tone(at + 0.012 + 0.075 * weight * t.random() ** 1.4, level * t.between(0.05, 0.14), from, from * t.between(1.4, 2), 0.008, 0.007, 0.002);
  }
  t.grains(at + 0.01, level * 0.16, 0.08 * weight, 14, 700, 2600, 0.003);
}

/** A step: the heel's weight, the sole on the ground, grit under it and the foot rolling off. `gait` 0 creeping .. 1 sprinting. */
function step(t: Take, stone: boolean, gait: number) {
  const k = () => t.vary(0.12), roll = t.between(0.052, 0.066) * (1.35 - gait * 0.35), weight = 0.55 + gait * 0.45;
  t.tone(0, 0.42 * weight, (stone ? 175 : 140) * k(), 72, 0.014, 0.017, 0.002);
  t.noise(0, 0.6 * weight, { pass: "low", from: (stone ? 700 : 480) * k(), to: 220, slide: 0.02, q: 0.7, attack: 0.0015, decay: stone ? 0.013 : 0.02 });
  if (stone) {
    t.noise(0.001, 0.55, { from: 1250 * k(), q: 1.4, attack: 0.0006, decay: 0.0065 });
    t.noise(0.002, 0.16 + 0.12 * gait, { from: 3600 * k(), q: 0.9, attack: 0.0005, decay: 0.003 });
    t.grains(0.006, 0.17, roll + 0.03, 12, 2200, 6200, 0.0014);
    t.noise(roll, 0.17, { from: 950 * k(), q: 1.1, attack: 0.002, decay: 0.009 });
  } else {
    t.grains(0.001, 0.34, roll + 0.045, 30, 480, 2100, 0.0035, 1.1);
    t.grains(0.004, 0.09, roll + 0.05, 14, 2400, 5200, 0.0015);
    t.noise(roll, 0.17, { from: 520 * k(), q: 0.9, attack: 0.004, decay: 0.014 });
  }
}

type Maker = (seconds: number) => Take;
/** Mono, or one take for each ear. */
type Made = Take | [Take, Take];

interface Recipe {
  /** How many different takes are made, so a repeated sound is never the same twice running. */
  takes: number;
  /** Peak level. */
  level: number;
  /** Seconds into the sound that it strikes, for sounds that lead up to something. */
  lead?: number;
  /** Rendered at half the sample rate: dull sounds lose nothing and take half the time and memory. */
  half?: boolean;
  fade?: number;
  make: (make: Maker, random: () => number) => Made;
}

/** A mono recipe whose layers are added to one take of `seconds`. */
const mono = (takes: number, level: number, seconds: number, build: (t: Take) => void, lead = 0): Recipe =>
  ({ takes, level, lead, make: (make) => { const t = make(seconds); build(t); return t; } });

const guns = (own: boolean, takes: number) => (gun: GunId): Recipe => ({ takes, level: 1, fade: 0.04, make: (make) => report(gun, own, make) });
const echoes = (far: boolean) => (gun: GunId): Recipe => ({ takes: 2, level: 1, half: true, fade: 0.3, make: (make, random) => echo(gun, far, make, random) });

const RECIPES = {
  // Your own shots, other people's, the echo of a near one and of one far off.
  "ar:own": guns(true, 5)("ar"), "smg:own": guns(true, 5)("smg"), "shotgun:own": guns(true, 3)("shotgun"), "sniper:own": guns(true, 2)("sniper"), "pistol:own": guns(true, 3)("pistol"),
  "ar:shot": guns(false, 4)("ar"), "smg:shot": guns(false, 4)("smg"), "shotgun:shot": guns(false, 2)("shotgun"), "sniper:shot": guns(false, 2)("sniper"), "pistol:shot": guns(false, 2)("pistol"),
  "ar:echo": echoes(false)("ar"), "smg:echo": echoes(false)("smg"), "shotgun:echo": echoes(false)("shotgun"), "sniper:echo": echoes(false)("sniper"), "pistol:echo": echoes(false)("pistol"),
  "ar:far": echoes(true)("ar"), "smg:far": echoes(true)("smg"), "shotgun:far": echoes(true)("shotgun"), "sniper:far": echoes(true)("sniper"), "pistol:far": echoes(true)("pistol"),

  // --- Handling ---
  /** The release pressed, the magazine rattling loose and sliding out of the well. */
  magOut: mono(3, 0.105, 0.26, (t) => {
    steel(t, 0.012, 0.35, 3100, 420, 0.006);
    steel(t, 0.04, 0.7, 1150, 230, 0.011, 0.6);
    slide(t, 0.045, 0.16, 0.13, 900, 2300);
  }, 0.04),
  /** The fresh one guided up the well and driven home, its catch snapping over. */
  magIn: mono(3, 0.135, 0.3, (t) => {
    slide(t, 0, 0.1, 0.14, 800, 2100);
    steel(t, 0.105, 1, 900, 135, 0.013, 0.7);
    t.noise(0.105, 0.5, { pass: "low", from: 620, to: 200, slide: 0.02, attack: 0.001, decay: 0.016 });
    steel(t, 0.121, 0.5, 2300, 330, 0.01);
  }, 0.105),
  /** The charging handle hauled back against its spring to the stop. */
  chargeBack: mono(3, 0.092, 0.2, (t) => {
    slide(t, 0, 0.085, 0.24, 1200, 3300);
    steel(t, 0.09, 0.8, 1650, 260, 0.01);
  }, 0.09),
  /** Let go: the bolt flies home and strips a round. */
  chargeHome: mono(3, 0.135, 0.26, (t) => {
    t.whoosh(0, 0.12, 0.026, 1500, 3000, 1.2, 0.8);
    steel(t, 0.022, 1, 1900, 205, 0.02);
    steel(t, 0.034, 0.45, 2850, 300, 0.012);
    t.ring(0.022, 0.05, [[3900, 1, 0.026], [5650, 0.7, 0.02]]);
  }, 0.022),
  /** The shotgun's forend dragged back, the hull thrown clear at the end of it. */
  pumpBack: mono(3, 0.26, 0.3, (t) => {
    slide(t, 0, 0.075, 0.24, 650, 1900);
    steel(t, 0.078, 1, 1150, 165, 0.017, 0.75);
    t.noise(0.078, 0.4, { from: 520, q: 1.2, attack: 0.001, decay: 0.018 });
    steel(t, 0.097, 0.32, 2400, 330, 0.01);
  }, 0.078),
  /** Shoved forward: a fresh shell lifted, chambered and locked behind. */
  pumpHome: mono(3, 0.31, 0.32, (t) => {
    slide(t, 0, 0.07, 0.24, 800, 2400);
    steel(t, 0.06, 0.35, 2100, 300, 0.008);
    steel(t, 0.076, 1, 1500, 185, 0.02);
    t.noise(0.076, 0.45, { from: 640, q: 1.2, attack: 0.001, decay: 0.02 });
  }, 0.076),
  /** A shell pressed past the loading gate, which snaps shut behind it. */
  shellIn: mono(4, 0.17, 0.2, (t) => {
    slide(t, 0, 0.062, 0.12, 1100, 2600);
    steel(t, 0.066, 0.9, 1300, 240, 0.01, 0.6);
    steel(t, 0.09 * t.vary(0.06), 0.55, 2500, 340, 0.009);
  }, 0.066),
  /** The big rifle's bolt: unlocked and drawn straight back. */
  boltBack: mono(3, 0.2, 0.26, (t) => {
    steel(t, 0.006, 0.45, 2700, 380, 0.008);
    slide(t, 0.012, 0.068, 0.2, 1300, 3300);
    steel(t, 0.07, 0.9, 1750, 255, 0.017);
  }, 0.07),
  /** And home, its lugs locking a hair after. */
  boltHome: mono(3, 0.25, 0.28, (t) => {
    slide(t, 0, 0.055, 0.2, 1400, 3600);
    steel(t, 0.058, 1, 2050, 225, 0.02);
    steel(t, 0.075, 0.5, 3100, 340, 0.011);
    t.ring(0.058, 0.04, [[4400, 1, 0.028], [6900, 0.6, 0.02]]);
  }, 0.058),
  /** A single action's two clicks: the half-cock notch, then full cock with the cylinder locking. */
  cockHalf: mono(3, 0.2, 0.1, (t) => steel(t, 0.002, 1, 2650, 420, 0.007), 0.002),
  cockFull: mono(3, 0.29, 0.14, (t) => {
    steel(t, 0.002, 1, 2150, 330, 0.011);
    steel(t, 0.013, 0.55, 3500, 460, 0.008);
  }, 0.002),
  /** A cartridge sliding into its chamber, and the cylinder clicking round to the next. */
  roundIn: mono(4, 0.08, 0.24, (t) => {
    t.grains(0, 0.12, 0.05, 9, 2600, 6200, 0.0015);
    steel(t, 0.05, 1, 1700, 330, 0.009, 0.8);
    t.ring(0.05, 0.13, [[4650 * t.vary(0.04), 1, 0.022], [7300, 0.6, 0.014]]);
    steel(t, 0.128 * t.vary(0.03), 0.5, 3000, 460, 0.006);
  }, 0.05),
  /** The hammer falling on nothing. */
  dryFire: mono(3, 0.17, 0.14, (t) => {
    steel(t, 0.001, 1, 2300, 480, 0.008);
    t.noise(0.001, 0.3, { from: 1050, q: 3, attack: 0.0005, decay: 0.012 });
    t.ring(0.003, 0.07, [[1480, 1, 0.026], [3260, 0.5, 0.02]]);
  }),
  /** A long gun swung up on its sling and both hands closing on it. */
  drawLong: mono(3, 0.055, 0.42, (t) => {
    cloth(t, 0, 0.3, 0.2);
    steel(t, 0.1 * t.vary(0.08), 0.8, 1050, 190, 0.01, 0.45);
    steel(t, 0.178 * t.vary(0.06), 0.5, 2300, 300, 0.009, 0.7);
  }),
  /** The revolver clearing its leather. */
  drawPistol: mono(3, 0.055, 0.32, (t) => {
    t.whoosh(0, 0.42, 0.1, 500, 1900, 0.9, 0.7);
    t.grains(0, 0.3, 0.1, 16, 900, 2600, 0.003);
    steel(t, 0.115 * t.vary(0.06), 0.75, 1900, 290, 0.01, 0.7);
  }),
  /** Spent brass on the ground off to your right, a bounce at a time. */
  brass: casing(5, 0.026, (t, at, level) => t.ring(at, level, [[3350 * t.vary(0.06), 0.5, 0.02], [5480 * t.vary(0.06), 0.8, 0.022], [8150 * t.vary(0.05), 0.5, 0.014]])),
  /** A shotgun hull: plastic with a brass foot, so it only clops. */
  hull: casing(3, 0.04, (t, at, level) => {
    t.noise(at, level * 0.9, { from: 1050 * t.vary(0.1), q: 3, attack: 0.0005, decay: 0.009 });
    t.ring(at, level * 0.35, [[2650 * t.vary(0.06), 1, 0.012], [5200, 0.5, 0.009]]);
  }),

  // --- Blades ---
  /** A handle of the butterfly knife swinging into the other, or into the tang. */
  clack: mono(9, 0.12, 0.16, (t) => {
    const pitch = t.between(2300, 3500);
    handle(t, 0.001, 1, pitch, t.between(0.012, 0.022));
    // Loose on its pin, it chatters once.
    handle(t, t.between(0.007, 0.017), t.between(0.2, 0.42), pitch * t.between(1.05, 1.2), 0.01);
  }),
  latch: mono(5, 0.15, 0.14, (t) => {
    handle(t, 0.001, 0.4, t.between(4300, 4900), 0.006);
    handle(t, t.between(0.013, 0.019), 1, t.between(3600, 4200), 0.012);
    t.tone(0.015, 0.25, 900, 620, 0.01, 0.007);
  }, 0.015),
  /** The knife turning round the fingers: the air chopped once for each edge going by. */
  spin: mono(6, 0.056, 0.34, (t) => {
    const beat = t.between(0.058, 0.072), top = t.between(2700, 3700);
    for (let i = 0; i < 4; i++) t.whoosh(i * beat, [0.7, 1, 0.75, 0.4][i] * t.vary(0.15), beat * 1.35, 900, top * (1 - i * 0.07), 1.5, 0.5);
  }),
  /** The long blade turning over: slower and deeper. */
  sweep: mono(4, 0.07, 0.5, (t) => {
    t.whoosh(0, 0.8, t.between(0.3, 0.38), 320, t.between(1300, 1700), 1.3, 0.45);
    t.whoosh(0.03, 0.22, 0.3, 1500, 3800, 1.8, 0.45);
  }),
  cutKnife: mono(5, 0.092, 0.3, (t) => {
    t.whoosh(0.01, 1, t.between(0.15, 0.18), 700, t.between(3000, 3900), 1.4, 0.5);
    t.whoosh(0, 0.55, 0.19, 260, 850, 1, 0.5);
  }, 0.09),
  cutKnifeHeavy: mono(3, 0.105, 0.36, (t) => {
    t.whoosh(0.01, 1, t.between(0.2, 0.23), 420, t.between(2200, 2700), 1.3, 0.5);
    t.whoosh(0, 0.8, 0.24, 180, 620, 1, 0.5);
  }, 0.115),
  cutKatana: mono(5, 0.125, 0.6, (t) => katanaCut(t, 1), 0.15),
  cutKatanaHeavy: mono(3, 0.145, 0.72, (t) => katanaCut(t, 1.25), 0.19),
  /** The katana drawn: the guard thumbed loose, the back of the blade singing along the scabbard's mouth, then ringing free. */
  unsheathe: mono(2, 0.065, 1.4, (t) => {
    cloth(t, 0, 0.12, 0.16);
    handle(t, 0.19, 0.4, 2100, 0.008);
    // The clip draws the blade between 0.24 and 0.45 s.
    const edge = [2150, 3480, 5230, 7600];
    edge.forEach((hz, i) => t.whoosh(0.21, 0.34 * 0.8 ** i, 0.25, hz * 0.72, hz, 9, 0.9));
    t.whoosh(0.21, 0.3, 0.25, 1400, 5200, 0.9, 0.88);
    t.ring(0.435, 0.14, edge.map((hz, i) => [hz * t.vary(0.01), 0.75 ** i, 0.26 - i * 0.045]));
    t.ring(0.435, 0.09, edge.map((hz, i) => [hz * 1.006, 0.75 ** i, 0.22 - i * 0.04]));
  }),
  /** The katana settling into the hands: wood, cord and the collar's click. */
  seat: mono(3, 0.1, 0.2, (t) => {
    t.noise(0.001, 0.7, { from: 520, q: 1.8, attack: 0.001, decay: 0.012 });
    steel(t, 0.001, 0.6, 1500, 260, 0.01, 0.6);
    handle(t, 0.016, 0.3, 3300, 0.012);
  }),
  stab: mono(5, 0.28, 0.3, (t) => flesh(t, 0, 1, 1)),
  /** From behind: driven to the hilt, which knocks home after the point goes in. */
  backstab: mono(4, 0.3, 0.46, (t) => {
    flesh(t, 0, 0.75, 1.3);
    flesh(t, 0.05, 1, 1.9);
    t.tone(0.05, 0.8, 125, 52, 0.03, 0.042, 0.003);
  }),

  // --- Everything else ---
  blast: { takes: 2, level: 1, fade: 0.2, make: (make) => {
    const t = make(1.5);
    t.blast(0, 1.2, 0.0035);
    t.blast(0.011, 0.7, 0.006);
    t.noise(0, 0.7, { pass: "high", from: 1700, attack: 0.0003, decay: 0.016 });
    t.noise(0, 1, { pass: "low", from: 7000, to: 190, slide: 0.07, q: 0.7, attack: 0.001, hold: 0.012, decay: 0.17 });
    t.noise(0, 0.55, { from: 260, q: 1.1, attack: 0.003, decay: 0.15 });
    t.tone(0, 1.15, 92, 30, 0.09, 0.26, 0.003);
    t.drive(3.4);
    return t.lowCut(26);
  } },
  /** The blast rolling away, with dirt and splinters coming down through it. */
  blastEcho: { takes: 2, level: 1, half: true, fade: 0.6, make: (make, random) => {
    const slaps = [0.07, 0.14, 0.24, 0.38, 0.56].map((at) => at * (0.88 + 0.24 * random()));
    return [0, 1].map((ear) => {
      const t = make(3);
      slaps.forEach((at, i) => t.noise(at * (ear ? 1.05 : 0.95), 0.7 * 0.74 ** i, { pass: "low", from: 1900 * 0.82 ** i, to: 200, slide: 0.08, q: 0.6, attack: 0.012, decay: 0.08 + 0.02 * i }));
      // From far off this is the blast's arrival; close by it only thickens it.
      t.noise(0, 0.7, { pass: "low", from: 1300, to: 170, slide: 0.07, q: 0.6, attack: 0.01, decay: 0.09 });
      t.tone(0, 0.55, 74, 40, 0.06, 0.14, 0.01);
      t.noise(0.02, 0.45, { pass: "low", from: 1500, to: 130, slide: 0.5, q: 0.55, attack: 0.06, decay: 0.62 });
      t.grains(0.3, 0.13, 1.3, 34, 900, 4200, 0.004);
      return t.lowCut(36);
    }) as [Take, Take];
  } },
  stoneCreep: mono(5, 0.1, 0.17, (t) => step(t, true, 0)), stoneWalk: mono(6, 0.1, 0.17, (t) => step(t, true, 0.5)), stoneRun: mono(6, 0.1, 0.16, (t) => step(t, true, 1)),
  earthCreep: mono(5, 0.085, 0.2, (t) => step(t, false, 0)), earthWalk: mono(6, 0.085, 0.19, (t) => step(t, false, 0.5)), earthRun: mono(6, 0.085, 0.18, (t) => step(t, false, 1)),
  /** A bullet in a wall: the smack, the wall's dull answer and chips falling away. */
  hitWall: mono(5, 0.32, 0.2, (t) => {
    t.blast(0, 0.8, 0.00025);
    t.noise(0, 0.7, { from: 2500 * t.vary(0.15), q: 0.8, attack: 0.0002, decay: 0.006 });
    t.noise(0, 0.26, { pass: "low", from: 850, to: 300, slide: 0.02, attack: 0.001, decay: 0.017 });
    t.grains(0.006, 0.16, 0.13, 20, 2200, 7000, 0.0018);
  }),
  /** In the dirt: a thud and a spit of soil. */
  hitGround: mono(4, 0.235, 0.2, (t) => {
    t.noise(0, 0.9, { pass: "low", from: 1300 * t.vary(0.15), to: 220, slide: 0.012, attack: 0.0006, decay: 0.018 });
    t.tone(0, 0.5, 190, 85, 0.012, 0.016);
    t.grains(0.004, 0.24, 0.12, 24, 700, 3000, 0.003);
  }),
  /** Now and then the round whines away off something hard. */
  ricochet: mono(4, 0.14, 0.5, (t) => {
    const from = t.between(2700, 4300);
    t.tone(0, 1, from, from * 0.42, 0.2, 0.09, 0.008);
    t.tone(0, 0.4, from * 1.507, from * 0.66, 0.18, 0.06, 0.008);
    t.whoosh(0, 0.35, 0.3, from * 0.5, from, 3, 0.15);
  }),
  /** A grenade's cast shell knocking on the ground: you place it by ear, so it stays bright. */
  clink: mono(5, 0.21, 0.24, (t) => {
    const k = t.vary(0.08);
    t.noise(0, 0.6, { pass: "high", from: 3600, attack: 0.0002, decay: 0.0014 });
    t.noise(0, 0.8, { from: 1150 * k, q: 1.6, attack: 0.0004, decay: 0.007 });
    t.ring(0, 0.6, [[1680 * k, 0.6, 0.022], [2950 * k, 0.6, 0.028], [4720 * k, 0.4, 0.018], [6900 * k, 0.2, 0.01]]);
    t.tone(0, 0.4, 330, 210, 0.01, 0.01);
  }),
  /** The pin's ring turned and pulled through. */
  pin: mono(3, 0.068, 0.2, (t) => {
    handle(t, 0.001, 0.8, 2900, 0.01);
    slide(t, 0.02, 0.062, 0.2, 2200, 4800);
    handle(t, 0.064, 1, 4100, 0.016);
  }),
  /** The lever flung off by its spring. */
  lever: mono(3, 0.07, 0.24, (t) => {
    handle(t, 0.001, 0.8, 2500, 0.014);
    t.ring(0.001, 0.2, [[3700 * t.vary(0.03), 1, 0.045], [5900, 0.5, 0.03]]);
  }),
  /** A hit confirmed: dry and gone at once, so a burst's can be counted. */
  hitBody: mono(3, 0.2, 0.08, (t) => {
    t.noise(0, 0.5, { from: 3000, q: 1.2, attack: 0.0002, decay: 0.0028 });
    t.ring(0, 0.6, [[1480 * t.vary(0.015), 1, 0.0085], [2310, 0.4, 0.005]]);
    t.tone(0, 0.4, 620, 380, 0.006, 0.007);
  }),
  /** In the head: a struck helmet, damped short, that can't be mistaken for a body hit. */
  hitHead: mono(3, 0.275, 0.26, (t) => {
    t.noise(0, 0.5, { from: 4200, q: 1.1, attack: 0.0002, decay: 0.0028 });
    t.ring(0, 0.62, [[2210 * t.vary(0.008), 1, 0.026], [3390, 0.5, 0.02], [5260, 0.25, 0.012]]);
    t.tone(0.002, 0.45, 520, 250, 0.01, 0.014);
  }),
  /** Under the kill's two notes: a clipped strike with some weight to it. */
  kill: mono(3, 0.15, 0.2, (t) => {
    steel(t, 0, 0.6, 2300, 300, 0.01);
    t.tone(0, 0.7, 170, 74, 0.018, 0.026, 0.0015);
  }),
} satisfies Record<string, Recipe>;

/** A long blade cutting: the whole length of it moving air, a low note from its flat and a breath of steel after. */
function katanaCut(t: Take, slow: number) {
  const seconds = 0.3 * slow, low = t.vary(0.1) / slow;
  t.whoosh(0, 1, seconds, 260 * low, 1500 * low, 1.1, 0.5);
  t.whoosh(0.02 * slow, 0.55, seconds * 0.85, 900 * low, 3900 * low, 1.6, 0.5);
  t.whoosh(0.03 * slow, 0.42, seconds * 0.75, 420 * low, 980 * low, 9, 0.5);
  t.ring(0.17 * slow, 0.022, [[2480 * t.vary(0.03), 1, 0.09], [4020 * t.vary(0.03), 0.8, 0.07], [6350, 0.4, 0.045]]);
}

/** Something small bouncing on the ground, over to the right: three or four bounces, each sooner and softer. */
function casing(takes: number, level: number, bounce: (t: Take, at: number, level: number) => void): Recipe {
  return { takes, level, make: (make) => {
    const right = make(0.55), left = make(0.55);
    let at = 0.001, gap = right.between(0.11, 0.16), loud = 1;
    for (let i = 0; i < 4; i++) {
      bounce(right, at, loud);
      at += gap; gap *= right.between(0.5, 0.7); loud *= right.between(0.4, 0.65);
    }
    return [left.add(right, 0.0004, 0.5), right];
  } };
}

export type SoundName = keyof typeof RECIPES;
export const SOUND_NAMES = Object.keys(RECIPES) as SoundName[];

/** The takes of one sound, brought to its level: one Float32Array per ear, or a single one. */
export function render(name: SoundName, take: number, rate: number): { channels: Float32Array<ArrayBuffer>[]; rate: number } {
  const recipe: Recipe = RECIPES[name];
  let seed = take + 1;
  for (let i = 0; i < name.length; i++) seed = Math.imul(seed ^ name.charCodeAt(i), 0x01000193);
  const random = seeded(seed), at = recipe.half ? rate / 2 : rate;
  const made = recipe.make((seconds) => new Take(at, seconds, random), random), takes = Array.isArray(made) ? made : [made];
  const loudest = Math.max(...takes.map((t) => t.peak()));
  for (const t of takes) t.finish((recipe.level * t.peak()) / (loudest || 1), recipe.fade);
  return { channels: takes.map((t) => t.data), rate: at };
}

/** Devices running faster than this still get sounds made for it: nothing here goes any higher. */
const MAX_RATE = 48000;

/**
 * Every baked sound as playable buffers. Each take is worked out once: ahead of time by `warm`,
 * a little whenever the page is idle, or on the spot if it is wanted before that.
 */
export class SoundBank {
  private takes = new Map<SoundName, (AudioBuffer | null)[]>();
  private last = new Map<SoundName, number>();
  private rate: number;

  constructor(private ctx: BaseAudioContext) {
    this.rate = Math.min(MAX_RATE, ctx.sampleRate);
    for (const name of SOUND_NAMES) this.takes.set(name, new Array(RECIPES[name].takes).fill(null));
  }

  private build(name: SoundName, take: number) {
    const { channels, rate } = render(name, take, this.rate);
    const buffer = this.ctx.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((data, i) => buffer.copyToChannel(data, i));
    return (this.takes.get(name)![take] = buffer);
  }

  /** A take of `name`, never the one played last time, and how far into it the sound strikes (s). */
  pick(name: SoundName): [buffer: AudioBuffer, lead: number] {
    const takes = this.takes.get(name)!, last = this.last.get(name) ?? -1;
    let take = Math.floor(Math.random() * (last < 0 ? takes.length : takes.length - 1));
    if (last >= 0 && take >= last) take++;
    take = Math.min(take, takes.length - 1);
    this.last.set(name, take);
    return [takes[take] ?? this.build(name, take), (RECIPES[name] as Recipe).lead ?? 0];
  }

  /** Makes the takes still missing, guns first, a few milliseconds of work at a time. */
  warm() {
    const left = SOUND_NAMES.flatMap((name) => this.takes.get(name)!.map((_, take) => [name, take] as const));
    const work = (idle?: IdleDeadline) => {
      do {
        const next = left.shift();
        if (!next) return;
        if (!this.takes.get(next[0])![next[1]]) this.build(...next);
      } while ((idle?.timeRemaining() ?? 0) > 6);
      if (typeof requestIdleCallback === "function") requestIdleCallback(work, { timeout: 100 });
      else setTimeout(work, 20);
    };
    work();
  }
}
