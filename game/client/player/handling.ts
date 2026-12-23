import { REVOLVER_ROUNDS, REVOLVER_ROUND_SEAT, WEAPONS, type WeaponId } from "../../shared/weapons";
import * as THREE from "three";
import type { LeftPose, RightPose } from "./grip";
import { samplePath, type PathKey } from "./bladePath";
import { KATANA, KATANA_SHEATHED, KNIFE } from "./blades";
import { VIEW_HOLD } from "./viewHold";

/**
 * Keyframed weapon handling: reloads, pump / bolt cycling after a shot and drawing the gun.
 * A clip moves the gun relative to where it is held, sends each hand between the grip poses
 * in grip.ts (or to the belt pouch), and drives the moving parts. Times are 0..1 of the clip.
 */

/** [x, y, z, pitch, yaw, roll] in view space: +pitch raises the muzzle, +yaw swings it left, +roll tips the top left. */
export type GunOffset = [number, number, number, number, number, number];

export interface HandKey<P extends string> {
  pose: P;
  /** 0..1 toward the belt pouch (fetching a magazine or shell). */
  pouch?: number;
  /** Hanging at the hip, wherever the gun is: the free hand of a one-handed gun. */
  belt?: boolean;
  /** Metres pulled back along the gun (racking a charging handle). */
  pull?: number;
  /** Metres out to the left of the gun (negative: to its right), to pass around it. */
  clear?: number;
  /** Metres down off the gun: fingers wrapped over a handguard have to lift clear before the hand moves aside. */
  drop?: number;
  /** Round the katana's scabbard instead of its handle. */
  sheath?: boolean;
}

/** How far each finger is opened out of its hold (0 closed on it .. 1 open and spread; below 0 it curls on into the palm): thumb, index, middle, ring, little. */
export type Fingers = readonly [number, number, number, number, number];

export interface HandBlend<P extends string> { a: HandKey<P>; b: HandKey<P>; k: number }

export interface Handling {
  gun: GunOffset;
  left: HandBlend<LeftPose>;
  right: HandBlend<RightPose>;
  /** Magazine slide out of its well (m); held = travels with the left hand. */
  mag: number; magHeld: boolean; magVisible: boolean;
  /** Pump slide back (m). */
  pump: number;
  /** Bolt pulled back (0..1): the sniper is a straight-pull action. */
  boltPull: number;
  /** Charging handle pulled back (m). */
  charge: number;
  /** Revolver hammer: 0 cocked, 1 fallen. Its cylinder turning to the next chamber (0..1). */
  hammer: number; cylinder: number;
  /** Shell distance below the loading port (m); held = shown in the left hand. */
  shell: number; shellHeld: boolean;
  /** The balisong's handles: 0 open in the hand .. 1 folded shut over the blade. */
  safe: number; bite: number;
  /** The knife turned about its pins in the fingers (degrees, counter-clockwise as the eye sees it). */
  spin: number;
  /** Which of the knife's handles the hand has: 0 the bite handle (the blade folds toward the hand), 1 the safe one (away from it). */
  held: number;
  /**
   * The knife's hand let go of the fixed hold: 0 clasped on the handle .. 1 turned by itself (`handTurn`, view
   * space) with the pins resting where `rests` says: 0 between the pads of thumb and index, 1 across the
   * fingers, 2 on the side of the index finger.
   */
  loose: number; handTurn: THREE.Quaternion; rests: number;
  /** Metres down the held handle from the pins that the loose hand has it by, and 0..1 the left hand is on the right wrist. */
  along: number; brace: number;
  /** The katana turned this far ahead of the hand on its handle (degrees, the same way): it spins round the hand. */
  twirl: number;
  /** The holding hand's fingers opened out of their hold: the right's on the knife, the left's on the katana. */
  fingers: number[]; leftFingers: number[];
  /** 0..1 the katana's left hand is off its handle, over it and out of view below. */
  away: number;
  /** Distance from the sword guard to the scabbard mouth during the reveal (m). */
  sheathPull: number;
  /** 0..1 of the way the scabbard (and the hand on it) has gone off the sword to the hip. */
  sheathPark: number;
}

export type Keys<T> = [number, T][];
export interface Clip {
  /** Normalized time at the end of the fast cut, also used by sound, camera roll and the trail. */
  contact?: number;
  gun?: Keys<GunOffset>;
  /** A blade's motion as seen on the screen (bladePath.ts), instead of `gun` offsets. `anchor` is the point of the weapon the keys follow. */
  path?: { keys: PathKey[]; anchor: THREE.Vector3 };
  left?: Keys<HandKey<LeftPose>>;
  right?: Keys<HandKey<RightPose>>;
  mag?: Keys<number>; magHeld?: Keys<boolean>; magVisible?: Keys<boolean>;
  pump?: Keys<number>;
  boltPull?: Keys<number>;
  charge?: Keys<number>;
  hammer?: Keys<number>; cylinder?: Keys<number>;
  shell?: Keys<number>; shellHeld?: Keys<boolean>;
  /** How far the blade is folded on the handle that is `held`, and the other handle on the blade (0..1). */
  fold?: Keys<number>; free?: Keys<number>;
  spin?: Keys<number>; twirl?: Keys<number>; away?: Keys<number>;
  held?: Keys<number>; loose?: Keys<number>; handTurn?: Keys<THREE.Quaternion>; rests?: Keys<number>;
  along?: Keys<number>; brace?: Keys<number>;
  fingers?: Keys<Fingers>; leftFingers?: Keys<Fingers>;
  sheathPull?: Keys<number>;
  sheathPark?: Keys<number>;
  cues?: [number, BladeCue][];
}

const REST: GunOffset = [0, 0, 0, 0, 0, 0];
const SUPPORT: HandKey<LeftPose> = { pose: "support" };
const GRIP: HandKey<RightPose> = { pose: "grip" };
const MAG: HandKey<LeftPose> = { pose: "mag" };
const POUCH: HandKey<LeftPose> = { pose: "mag", pouch: 1 };
/** Past the end of the magazine, down its slope: fingers around it slide off, not through it. */
const OFF_MAG: HandKey<LeftPose> = { pose: "mag", drop: 0.11, pull: -0.02 };
/** The same for a straight magazine, further down: the thumb rides up behind it. */
const OFF_STRAIGHT_MAG: HandKey<LeftPose> = { pose: "mag", drop: 0.14 };
const SHELL: HandKey<LeftPose> = { pose: "shell" };
const SHELL_POUCH: HandKey<LeftPose> = { pose: "shell", pouch: 1 };
const BOLT: HandKey<RightPose> = { pose: "bolt" };
/**
 * Between the grip and the bolt: first off the bottom of the grip along its slant, then out to the right.
 * Fingers round the grip slide off its end; a straight line would take them through it and the receiver.
 */
const GRIP_DOWN: HandKey<RightPose> = { pose: "grip", drop: 0.1, pull: 0.066 };
const GRIP_OUT: HandKey<RightPose> = { pose: "grip", clear: -0.06, drop: 0.1, pull: 0.066 };
const BOLT_OUT: HandKey<RightPose> = { pose: "bolt", clear: -0.05 };

/** `base` nudged by `d` (same layout as GunOffset, missing entries are 0). */
const nudge = (base: GunOffset, ...d: number[]): GunOffset => base.map((v, i) => v + (d[i] ?? 0)) as GunOffset;

/** Metres a charging handle travels. */
const CHARGE_PULL = 0.06;
/** Metres out to the gun's left the support hand swings when changing hold. */
const SWING = 0.075;
const DROP = 0.075;

/** Box-magazine swap: tilt, drop the mag, fetch another from the belt, seat it, rack the handle. */
const MAG_RELOAD: Clip = (() => {
  // Kept low at the side with the muzzle down, the magazine well turned toward the eye: the change is seen below the middle of the view.
  const tilt: GunOffset = [0.014, -0.004, -0.03, -0.07, 0.02, -0.36];
  // Rolled toward the support hand, so the handle shows at the back of the gun.
  const rack: GunOffset = [0.02, -0.016, -0.05, -0.06, -0.02, 0.42];
  const hold: HandKey<LeftPose> = { pose: "charge" }, pulled: HandKey<LeftPose> = { pose: "charge", pull: CHARGE_PULL };
  return {
    gun: [
      [0, REST], [0.12, tilt], [0.14, tilt], [0.19, nudge(tilt, 0, -0.012, 0, -0.03)], [0.26, tilt],
      [0.6, tilt], [0.645, nudge(tilt, 0, 0.012, 0, 0.06)], [0.7, tilt],
      [0.75, rack], [0.78, rack], [0.83, nudge(rack, 0, 0, 0.018)], [0.85, nudge(rack, 0, 0, 0.018)], [0.87, nudge(rack, 0, 0, -0.008, 0.05)], [0.96, REST],
    ],
    // Between holds the hand swings out around the gun: a straight line would cut through it.
    left: [
      [0, SUPPORT], [0.04, { ...SUPPORT, drop: DROP }], [0.08, OFF_MAG], [0.11, MAG], [0.24, MAG], [0.35, POUCH], [0.45, POUCH], [0.56, MAG], [0.66, MAG],
      [0.695, OFF_MAG], [0.725, { ...hold, clear: SWING }], [0.76, hold], [0.78, hold], [0.83, pulled], [0.85, pulled],
      [0.885, { ...pulled, clear: SWING }], [0.925, { ...SUPPORT, drop: DROP }], [0.96, SUPPORT],
    ],
    mag: [[0.14, 0], [0.24, 0.16], [0.5, 0.16], [0.56, 0.06], [0.64, 0]],
    magHeld: [[0, false], [0.14, true], [0.66, false]],
    // Follows the hand back, then springs home the moment it lets go.
    charge: [[0.78, 0], [0.83, CHARGE_PULL], [0.85, CHARGE_PULL], [0.862, 0]],
  };
})();

/** The six-shooter's rounds go in one at a time (shared: each one seated adds to the count). */
const ROUNDS = REVOLVER_ROUNDS;
const ROUND_SEAT = REVOLVER_ROUND_SEAT;

const ROUND: HandKey<LeftPose> = { pose: "shell" };
/** Reaching back to the cartridge loops. */
const ROUND_LOOPS: HandKey<LeftPose> = { pose: "shell", pouch: 0.45, clear: 0.05 };
/** The free hand of a one-handed gun, down by the belt. */
const BELT: HandKey<LeftPose> = { pose: "support", belt: true };

const REVOLVER_RELOAD: Clip = (() => {
  // Muzzle up a little, low at the side of the view: both hands end up below the cylinder, so neither
  // hides it, and neither gets in the way of the fight.
  const tilt: GunOffset = [0.035, -0.055, -0.05, 0.13, -0.03, 0.15];
  const gun: Keys<GunOffset> = [[0, REST], [0.09, tilt]];
  const left: Keys<HandKey<LeftPose>> = [[0, BELT]];
  const shell: Keys<number> = [];
  const shellHeld: Keys<boolean> = [[0, false]];
  const cylinder: Keys<number> = [[0, 0]];
  for (const s of ROUNDS) {
    left.push([s, ROUND_LOOPS], [s + 0.055, ROUND], [s + ROUND_SEAT, ROUND]);
    shell.push([s, 0.05], [s + 0.055, 0.05], [s + ROUND_SEAT, 0.024]);
    shellHeld.push([s, true], [s + ROUND_SEAT + 0.002, false]);
    gun.push([s + ROUND_SEAT, nudge(tilt, 0, 0.004, 0, 0.02)], [s + 0.12, tilt]);
    // A click round to the next chamber. All six look alike, so it can then jump back unseen.
    cylinder.push([s + ROUND_SEAT, 0], [s + ROUND_SEAT + 0.03, 1], [s + ROUND_SEAT + 0.0301, 0]);
  }
  left.push([0.9, BELT]);
  gun.push([0.86, tilt], [0.95, [0, 0, 0, 0, 0, -0.08]], [1, REST]);
  // Half cock frees the cylinder; back to full cock for the first shot.
  return { gun, left, shell, shellHeld, cylinder, hammer: [[0, 0], [0.07, 0.45], [0.88, 0.45], [0.94, 0]] };
})();

/**
 * After each shot the thumb rolls the hammer back, turning the cylinder, as the muzzle comes down
 * from its kick (recoil.ts): the gun only tips a little toward the thumb doing the work.
 */
const REVOLVER_COCK: Clip = {
  gun: [[0, REST], [0.4, [0, 0, 0, 0.03, 0, 0.06]], [0.9, REST]],
  // The thumb lands on the fallen spur, then rides it back as the hammer rolls to full cock.
  right: [[0, GRIP], [0.18, { pose: "cock" }], [0.3, { pose: "cock" }], [0.62, { pose: "cocked" }], [0.7, { pose: "cocked" }], [1, GRIP]],
  hammer: [[0, 1], [0.3, 1], [0.62, 0]],
  cylinder: [[0.3, 0], [0.62, 1]],
};

/** When each shell starts its trip from the belt, and how long until it seats in the port. */
const SHELLS = [0.1, 0.28, 0.46, 0.64];
const SHELL_SEAT = 0.12;
/** Where the reload's closing pump reaches the back and front of its travel. */
const RELOAD_RACK = [0.94, 0.98] as const;

/** Sound cues in the shotgun's reload, as fractions of it: each shell seating, then the pump. */
export const SHOTGUN_RELOAD_CUES = { shells: SHELLS.map((s) => s + SHELL_SEAT), rack: RELOAD_RACK };

const SHOTGUN_RELOAD: Clip = (() => {
  const tilt: GunOffset = [0.016, -0.006, -0.02, -0.06, 0.02, -0.55];
  const gun: Keys<GunOffset> = [[0, REST], [0.1, tilt]];
  const left: Keys<HandKey<LeftPose>> = [[0, SUPPORT]];
  const shell: Keys<number> = [];
  const shellHeld: Keys<boolean> = [[0, false]];
  // Four shells, each fetched from the belt and thumbed up into the loading port.
  for (const s of SHELLS) {
    left.push([s, SHELL_POUCH], [s + 0.07, SHELL], [s + SHELL_SEAT, SHELL]);
    shell.push([s, 0.06], [s + 0.07, 0.06], [s + SHELL_SEAT, 0]);
    shellHeld.push([s, true], [s + SHELL_SEAT + 0.005, false]);
    gun.push([s + SHELL_SEAT, nudge(tilt, 0, 0.006, 0, 0.025)], [s + 0.15, tilt]);
  }
  left.push([0.82, SHELL_POUCH], [0.9, SUPPORT]);
  shell.push([0.82, 0.06]);
  gun.push([0.84, tilt], [0.9, [0, 0, 0, 0, 0, -0.1]], [0.94, [0, 0, 0.015, 0.03, 0, -0.06]], [1, REST]);
  return { gun, left, shell, shellHeld, pump: [[0.9, 0], [RELOAD_RACK[0], 0.085], [RELOAD_RACK[1], 0]] };
})();

const SHOTGUN_PUMP: Clip = {
  pump: [[0.25, 0], [0.5, 0.085], [0.75, 0]],
  gun: [[0, REST], [0.3, [0, -0.01, 0.005, 0.03, 0, -0.1]], [0.5, [0, -0.012, 0.015, 0.02, 0, -0.12]],
    [0.75, [0, -0.005, 0, 0.035, 0, -0.05]], [1, REST]],
};

const SNIPER_RELOAD: Clip = (() => {
  const tilt: GunOffset = [-0.012, -0.012, -0.07, -0.06, 0.06, 0.36];
  return {
    gun: [[0, REST], [0.08, tilt], [0.15, nudge(tilt, 0, 0, 0.008)], [0.2, tilt], [0.6, tilt],
      [0.64, nudge(tilt, 0, 0.01, 0, 0.05)], [0.68, tilt], [0.78, nudge(tilt, 0, 0, -0.006)], [0.9, tilt], [1, REST]],
    right: [[0, GRIP], [0.02, GRIP_DOWN], [0.04, GRIP_OUT], [0.055, BOLT_OUT], [0.07, BOLT], [0.17, BOLT], [0.195, BOLT_OUT], [0.21, GRIP_OUT], [0.23, GRIP_DOWN], [0.25, GRIP],
      [0.66, GRIP], [0.675, GRIP_DOWN], [0.69, GRIP_OUT], [0.705, BOLT_OUT], [0.72, BOLT], [0.84, BOLT], [0.865, BOLT_OUT], [0.88, GRIP_OUT], [0.905, GRIP_DOWN], [0.93, GRIP]],
    boltPull: [[0.11, 0], [0.17, 1], [0.74, 1], [0.8, 0]],
    // Off the foregrip down and away, then up the magazine from below: never through the gun.
    left: [[0, SUPPORT], [0.1, { ...SUPPORT, drop: 0.14 }], [0.17, OFF_STRAIGHT_MAG], [0.2, MAG], [0.24, MAG], [0.34, POUCH], [0.44, POUCH], [0.55, MAG], [0.62, MAG],
      [0.66, OFF_STRAIGHT_MAG], [0.71, { ...SUPPORT, drop: 0.14 }], [0.76, SUPPORT]],
    mag: [[0.24, 0], [0.31, 0.1], [0.48, 0.1], [0.55, 0.05], [0.61, 0]],
    magHeld: [[0, false], [0.24, true], [0.62, false]],
  };
})();

const SNIPER_BOLT: Clip = (() => {
  const work: GunOffset = [-0.02, -0.03, -0.09, 0.05, 0.08, 0.3];
  // The shot's kick (recoil.ts) is ridden out before the bolt is worked.
  return {
    gun: [[0, REST], [0.12, REST], [0.3, work], [0.5, nudge(work, 0, 0, 0.01)], [0.56, nudge(work, 0, 0, 0.01)], [0.76, work], [1, REST]],
    right: [[0.18, GRIP], [0.22, GRIP_DOWN], [0.25, GRIP_OUT], [0.28, BOLT_OUT], [0.32, BOLT], [0.76, BOLT], [0.84, BOLT_OUT], [0.87, GRIP_OUT], [0.895, GRIP_DOWN], [0.92, GRIP]],
    boltPull: [[0.4, 0], [0.5, 1], [0.56, 1], [0.64, 0]],
  };
})();

/** Gun raised from below the frame (weapon switch, spawn). */
const DRAW: Keys<GunOffset> = [[0, [0.03, -0.16, 0.06, -0.8, 0.25, 0.45]], [1, REST]];

/** A pump or bolt cycle: `strokes` are where the action hits the back and front of its travel (0..1). */
interface Cycle { clip: Clip; seconds: number; strokes: readonly [number, number] }

export type BladeCue = "clack" | "latch" | "air";

export interface Moves {
  reload: Clip;
  cycle?: Cycle;
  rest?: HandKey<LeftPose>;
  /** The right hand between moves (absent: GRIP) and how far the katana stands out of its scabbard then (m). */
  hold?: HandKey<RightPose>;
  eased?: number;
  /** Where a blade is held between moves. */
  look?: { keys: PathKey[]; anchor: THREE.Vector3 };
  /** Attacks in turn and how long each runs (s); `each` lets one run longer as looks, cut short by the next attack. */
  swings?: { clips: Clip[]; seconds: number; each?: (number | undefined)[] };
  /** How long the heavy's clip runs (s), when it carries on past the heavy's interval as looks only. */
  heavySeconds?: number;
  /** Played over the equip time instead of only raising it into view. */
  draw?: Clip;
  /** A blade's draw can run on past the equip time as looks only, until it attacks or inspects (s). */
  drawSeconds?: number;
  inspect?: { clip: Clip; seconds: number }[];
  heavy?: Clip;
}

const CLIPS: Record<WeaponId, Moves> = {
  ar: { reload: MAG_RELOAD },
  smg: { reload: MAG_RELOAD },
  shotgun: { reload: SHOTGUN_RELOAD, cycle: { clip: SHOTGUN_PUMP, seconds: 0.36, strokes: [0.5, 0.75] } },
  sniper: { reload: SNIPER_RELOAD, cycle: { clip: SNIPER_BOLT, seconds: 0.64, strokes: [0.5, 0.64] } },
  pistol: { reload: REVOLVER_RELOAD, cycle: { clip: REVOLVER_COCK, seconds: 0.3, strokes: [0.3, 0.62] }, rest: BELT },
  knife: KNIFE,
  katana: KATANA,
};

function swingClip(weapon: WeaponId, swing: number, heavy: boolean) {
  const moves = CLIPS[weapon];
  return heavy ? moves.heavy : moves.swings?.clips[Math.max(0, swing) % moves.swings.clips.length];
}

/** How long a blow's clip runs (s). A heavy's may run past its interval as looks; the next blow cuts it short. */
export function swingSeconds(weapon: WeaponId, heavy: boolean, swing = 0) {
  const swings = CLIPS[weapon].swings;
  if (heavy) return CLIPS[weapon].heavySeconds ?? (WEAPONS[weapon].melee?.heavy.intervalMs ?? 0) / 1000;
  return swings ? swings.each?.[Math.max(0, swing) % swings.clips.length] ?? swings.seconds : 0;
}

/** How long a blade's plain cut takes, without the way back to rest that follows it (s). */
export function cutSeconds(weapon: WeaponId) {
  return CLIPS[weapon].swings?.seconds ?? 0;
}

/**
 * Which cut comes after `last`, `since` seconds later. The knife goes round its three. The katana's first is the
 * draw from its scabbard; while it is still out the cuts carry on from each other: across in both
 * hands, down from overhead, up from below. A heavy ends low, so the next comes up from there.
 */
export function nextSwing(weapon: WeaponId, last: number, since: number, afterHeavy: boolean) {
  if (weapon !== "katana") return since > 2 ? 0 : (last + 1) % (CLIPS[weapon].swings?.clips.length ?? 1);
  if (since > KATANA_SHEATHED) return 0;
  return afterHeavy ? 3 : (Math.max(0, last) % 3) + 1;
}

export function cutContact(weapon: WeaponId, swing: number, heavy: boolean) {
  return swingClip(weapon, swing, heavy)?.contact ?? 0;
}

function inspectMove(weapon: WeaponId, trick: number) {
  const moves = CLIPS[weapon].inspect;
  return moves?.[trick % moves.length];
}

export function inspectSeconds(weapon: WeaponId, trick = 0) {
  return inspectMove(weapon, trick)?.seconds ?? 0;
}

/** How long the draw animation runs (s): the equip time, or longer for a blade's flourish. */
export function drawSeconds(weapon: WeaponId) {
  return CLIPS[weapon].drawSeconds ?? WEAPONS[weapon].equipMs / 1000;
}

export function bladeCues(weapon: WeaponId, trick: number, draw = false) {
  return (draw ? CLIPS[weapon].draw : inspectMove(weapon, trick)?.clip)?.cues;
}

/** How long a pump or bolt gun takes to work its action after a shot (s), or null for other guns. */
export function cycleSeconds(weapon: WeaponId) {
  return CLIPS[weapon].cycle?.seconds ?? null;
}

/** Seconds after a shot that the action opens and closes, or null for guns without one. */
export function cycleStrokes(weapon: WeaponId): readonly [number, number] | null {
  const cycle = CLIPS[weapon].cycle;
  return cycle ? [cycle.strokes[0] * cycle.seconds, cycle.strokes[1] * cycle.seconds] : null;
}

export function createHandling(): Handling {
  return {
    gun: [...REST], left: { a: SUPPORT, b: SUPPORT, k: 0 }, right: { a: GRIP, b: GRIP, k: 0 },
    mag: 0, magHeld: false, magVisible: true, pump: 0, boltPull: 0, charge: 0, hammer: 0, cylinder: 0, shell: 0, shellHeld: false,
    safe: 0, bite: 0, spin: 0, held: 0, loose: 0, handTurn: new THREE.Quaternion(), rests: 0, along: 0, brace: 0, twirl: 0, fingers: [0, 0, 0, 0, 0], leftFingers: [0, 0, 0, 0, 0], away: 0, sheathPull: 0, sheathPark: 0,
  };
}

/** Copies a sampled pose into `out`, reusing its arrays. */
export function copyHandling(src: Handling, out: Handling) {
  for (let i = 0; i < 6; i++) out.gun[i] = src.gun[i];
  for (let i = 0; i < 5; i++) { out.fingers[i] = src.fingers[i]; out.leftFingers[i] = src.leftFingers[i]; }
  out.held = src.held; out.loose = src.loose; out.handTurn.copy(src.handTurn); out.rests = src.rests;
  out.along = src.along; out.brace = src.brace;
  out.spin = src.spin; out.twirl = src.twirl; out.away = src.away;
  out.left = { ...src.left }; out.right = { ...src.right };
  out.mag = src.mag; out.magHeld = src.magHeld; out.magVisible = src.magVisible; out.pump = src.pump; out.boltPull = src.boltPull;
  out.charge = src.charge; out.hammer = src.hammer; out.cylinder = src.cylinder; out.shell = src.shell; out.shellHeld = src.shellHeld;
  out.safe = src.safe; out.bite = src.bite;
  out.sheathPull = src.sheathPull; out.sheathPark = src.sheathPark;
  return out;
}

/** Blade timing for `sampleHandling`: how many swings so far (which one plays) and seconds since an inspect began. */
export interface MeleeTiming { swing?: number; sinceInspect?: number; trick?: number; heavy?: boolean }

/**
 * Samples the handling pose. `reload` is the reload progress (or -1); `sinceShot` and
 * `sinceDraw` are seconds since the last shot and since the gun was drawn.
 */
export function sampleHandling(weapon: WeaponId, reload: number, sinceShot: number, sinceDraw: number, out = createHandling(), melee: MeleeTiming = {}) {
  const clips = CLIPS[weapon];
  if (clips.look) follow(clips.look, 0, weapon, out);
  else out.gun.fill(0);
  out.left.a = out.left.b = clips.rest ?? SUPPORT; out.left.k = 0;
  out.right.a = out.right.b = clips.hold ?? GRIP; out.right.k = 0;
  out.mag = out.pump = out.boltPull = out.charge = out.hammer = out.cylinder = out.shell = out.safe = out.bite = out.spin = out.twirl = out.away = out.held = out.loose = out.rests = out.along = out.brace = 0;
  out.fingers.fill(0);
  out.leftFingers.fill(0);
  out.sheathPull = clips.eased ?? 0;
  out.sheathPark = 0;
  out.magHeld = out.shellHeld = false;
  out.magVisible = true;
  const inspect = inspectMove(weapon, melee.trick ?? 0);
  const heavy = melee.heavy ?? false;
  const duration = swingSeconds(weapon, heavy, melee.swing ?? 0);
  const sinceInspect = melee.sinceInspect ?? -1;
  let busy = true;
  if (reload >= 0) apply(clips.reload, Math.min(1, reload), out, weapon);
  else if (clips.cycle && sinceShot >= 0 && sinceShot < clips.cycle.seconds) apply(clips.cycle.clip, sinceShot / clips.cycle.seconds, out, weapon);
  else if (clips.swings && sinceShot >= 0 && sinceShot < duration) {
    apply(swingClip(weapon, melee.swing ?? 0, heavy)!, sinceShot / duration, out, weapon);
  } else if (inspect && sinceInspect >= 0 && sinceInspect < inspect.seconds) apply(inspect.clip, sinceInspect / inspect.seconds, out, weapon);
  else busy = false;
  const equip = WEAPONS[weapon].equipMs / 1000;
  const drawLength = drawSeconds(weapon);
  // A blade's flourish past the equip time gives way to any attack or inspect.
  if (clips.draw && sinceDraw >= equip && sinceDraw < drawLength && !busy) apply(clips.draw, sinceDraw / drawLength, out, weapon);
  if (sinceDraw >= 0 && sinceDraw < equip) {
    if (clips.draw) apply(clips.draw, sinceDraw / drawLength, out, weapon);
    if (!clips.draw) {
      const d = sampleVec(DRAW, sinceDraw / equip);
      for (let i = 0; i < 6; i++) out.gun[i] += d[i];
    }
  }
  return out;
}

const _fist = new THREE.Vector3(), _anchor = new THREE.Vector3(), _turn = new THREE.Quaternion(), _euler = new THREE.Euler();
/** Puts a blade where its path is at `t`, as the offsets the rig places every weapon by. */
function follow(p: { keys: PathKey[]; anchor: THREE.Vector3 }, t: number, weapon: WeaponId, out: Handling) {
  samplePath(p.keys, t, _fist, _turn);
  _fist.sub(_anchor.copy(p.anchor).applyQuaternion(_turn));
  const hold = VIEW_HOLD[weapon];
  _euler.setFromQuaternion(_turn, "YXZ");
  out.gun[0] = _fist.x - hold[0]; out.gun[1] = _fist.y - hold[1]; out.gun[2] = _fist.z - hold[2];
  out.gun[3] = _euler.x; out.gun[4] = _euler.y; out.gun[5] = _euler.z;
}

function apply(c: Clip, t: number, out: Handling, weapon: WeaponId) {
  if (c.path) follow(c.path, t, weapon, out);
  if (c.gun) { const g = sampleVec(c.gun, t); for (let i = 0; i < 6; i++) out.gun[i] = g[i]; }
  if (c.left) sampleHand(c.left, t, out.left);
  if (c.right) sampleHand(c.right, t, out.right);
  if (c.mag) out.mag = sampleNum(c.mag, t);
  if (c.magHeld) out.magHeld = sampleStep(c.magHeld, t);
  if (c.magVisible) out.magVisible = sampleStep(c.magVisible, t);
  if (c.pump) out.pump = sampleNum(c.pump, t);
  if (c.boltPull) out.boltPull = sampleNum(c.boltPull, t);
  if (c.charge) out.charge = sampleNum(c.charge, t);
  if (c.hammer) out.hammer = sampleNum(c.hammer, t);
  if (c.cylinder) out.cylinder = sampleNum(c.cylinder, t);
  if (c.shell) out.shell = sampleNum(c.shell, t);
  if (c.shellHeld) out.shellHeld = sampleStep(c.shellHeld, t);
  if (c.spin) out.spin = sampleSwing(c.spin, t);
  if (c.held) out.held = sampleStep(c.held, t);
  if (c.loose) out.loose = sampleNum(c.loose, t);
  if (c.rests) out.rests = sampleNum(c.rests, t);
  if (c.along) out.along = sampleNum(c.along, t);
  if (c.brace) out.brace = sampleNum(c.brace, t);
  if (c.handTurn) {
    const [i, k] = segment(c.handTurn, t);
    out.handTurn.slerpQuaternions(c.handTurn[i][1], c.handTurn[Math.min(i + 1, c.handTurn.length - 1)][1], k);
  }
  if (c.twirl) out.twirl = sampleNum(c.twirl, t, steady);
  if (c.away) out.away = sampleNum(c.away, t);
  if (c.fingers) sampleFingers(c.fingers, t, out.fingers);
  if (c.leftFingers) sampleFingers(c.leftFingers, t, out.leftFingers);
  if (c.sheathPull) out.sheathPull = sampleNum(c.sheathPull, t);
  if (c.sheathPark) out.sheathPark = sampleNum(c.sheathPark, t);
  if (c.fold && c.free) {
    const fold = sampleSwing(c.fold, t), free = sampleSwing(c.free, t);
    out.bite = out.held > 0.5 ? free : fold;
    out.safe = out.held > 0.5 ? fold : free;
  }
}

type Ease = (u: number) => number;
const eased: Ease = (u) => u * u * (3 - 2 * u);
/** A spin: it is up to speed at once and hardly slows before it is caught. */
const steady: Ease = (u) => 0.75 * u + 0.25 * u * u * (3 - 2 * u);

/** Index of the key segment containing t and the eased fraction across it. */
function segment<T>(keys: Keys<T>, t: number, ease: Ease = eased): [number, number] {
  if (t <= keys[0][0]) return [0, 0];
  for (let i = 0; i < keys.length - 1; i++) {
    const t0 = keys[i][0], t1 = keys[i + 1][0];
    if (t < t1) {
      const u = (t - t0) / (t1 - t0);
      return [i, ease(u)];
    }
  }
  return [keys.length - 1, 0];
}

function sampleNum(keys: Keys<number>, t: number, ease = eased) {
  const [i, k] = segment(keys, t, ease);
  const a = keys[i][1], b = keys[Math.min(i + 1, keys.length - 1)][1];
  return a + (b - a) * k;
}

/**
 * Something with weight swinging through its keys: it keeps its speed from one to the next, turns
 * back only by coming to rest, and never swings past them.
 */
function sampleSwing(keys: Keys<number>, t: number) {
  const last = keys.length - 1;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[last][0]) return keys[last][1];
  let i = 0;
  while (t >= keys[i + 1][0]) i++;
  const slope = (n: number) => (keys[n + 1][1] - keys[n][1]) / (keys[n + 1][0] - keys[n][0]);
  const speed = (n: number) => {
    if (n === 0 || n === last) return 0;
    const a = slope(n - 1), b = slope(n);
    return a * b <= 0 ? 0 : Math.sign(a) * Math.min(Math.abs(a + b) / 2, 3 * Math.min(Math.abs(a), Math.abs(b)));
  };
  const [t0, a] = keys[i], [t1, b] = keys[i + 1], dt = t1 - t0, u = (t - t0) / dt, v = 1 - u;
  return a * (1 + 2 * u) * v * v + b * u * u * (3 - 2 * u) + dt * u * v * (v * speed(i) - u * speed(i + 1));
}

const _vec: GunOffset = [0, 0, 0, 0, 0, 0];
function sampleVec(keys: Keys<GunOffset>, t: number) {
  const [i, k] = segment(keys, t);
  const a = keys[i][1], b = keys[Math.min(i + 1, keys.length - 1)][1];
  for (let j = 0; j < 6; j++) _vec[j] = a[j] + (b[j] - a[j]) * k;
  return _vec;
}

function sampleFingers(keys: Keys<Fingers>, t: number, out: number[]) {
  const [i, k] = segment(keys, t);
  const a = keys[i][1], b = keys[Math.min(i + 1, keys.length - 1)][1];
  for (let j = 0; j < 5; j++) out[j] = a[j] + (b[j] - a[j]) * k;
}

function sampleHand<P extends string>(keys: Keys<HandKey<P>>, t: number, out: HandBlend<P>) {
  const [i, k] = segment(keys, t);
  out.a = keys[i][1];
  out.b = keys[Math.min(i + 1, keys.length - 1)][1];
  out.k = k;
}

function sampleStep<T>(keys: Keys<T>, t: number) {
  let v = keys[0][1];
  for (const [kt, kv] of keys) if (t >= kt) v = kv;
  return v;
}
