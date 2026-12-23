import * as THREE from "three";
import { aimTurn, path, type Aim, type Look, type PathKey } from "./bladePath";
import type { BladeCue, Clip, Fingers, HandKey, Keys, Moves } from "./handling";
import type { LeftPose, RightPose } from "./grip";

/**
 * How the two blades move, copied beat for beat from footage: the katana from a Valorant Oni katana
 * showcase, the butterfly knife from a slow-motion showcase of all seven of its animations. Times
 * are seconds; where things are is written as seen on the screen (see `Look`).
 */

type Right = HandKey<RightPose>;
type Left = HandKey<LeftPose>;
type Shots = readonly (readonly [number, Look] | readonly [number, Look, "still"])[];

interface Parts {
  look: Shots; contact?: number;
  /** Seconds between which the whole move is held further left (share of the screen), to stay clear of the map. */
  aside?: readonly [from: number, to: number, by: number];
  left?: Keys<Left>; right?: Keys<Right>;
  held?: Keys<number>; loose?: Keys<number>; rests?: Keys<number>; hand?: Keys<Aim>;
  twirl?: Keys<number>; fingers?: Keys<Fingers>; leftFingers?: Keys<Fingers>;
  sheathPull?: Keys<number>; sheathPark?: Keys<number>; away?: Keys<number>;
  along?: Keys<number>; brace?: Keys<number>;
  knife?: readonly Rays[];
  cues?: Clip["cues"];
}

/** A clip written in seconds, scaled to 0..1 over `seconds` as handling.ts plays them. */
function clip(seconds: number, anchor: THREE.Vector3, p: Parts): { clip: Clip; seconds: number } {
  const k = <T>(keys?: Keys<T>) => keys?.map(([t, v]): [number, T] => [t / seconds, v]);
  const aside = (t: number) => !p.aside ? 0 : p.aside[2] * Math.max(0, Math.min(1, (t - p.aside[0]) / 0.18, (p.aside[1] - t) / 0.18));
  const look = p.look.map(([t, at, ...rest]) => [t, { ...at, at: [at.at[0] - aside(t), at.at[1]] }, ...rest]) as unknown as Shots;
  const keys: PathKey[] = path(look).map((key) => ({ ...key, t: key.t / seconds }));
  return {
    seconds,
    clip: {
      contact: p.contact === undefined ? undefined : p.contact / seconds, path: { keys, anchor },
      left: k(p.left), right: k(p.right), held: k(p.held), loose: k(p.loose), rests: k(p.rests), along: k(p.along), brace: k(p.brace), handTurn: k(p.hand?.map(([t, aim]): [number, THREE.Quaternion] => [t, aimTurn(aim)])), ...(p.knife && turns(p.knife, seconds)), twirl: k(p.twirl),
      fingers: k(p.fingers), leftFingers: k(p.leftFingers), sheathPull: k(p.sheathPull), sheathPark: k(p.sheathPark), away: k(p.away), cues: k(p.cues),
    },
  };
}

/** `look` with some of it changed. */
const but = (look: Look, change: Partial<Look>): Look => ({ ...look, ...change });

// ---------------------------------------------------------------------------- katana

/** The middle of the left fist on the handle, just behind the guard. */
const HILT = new THREE.Vector3(-0.003, 0.003, 0.065);
const HILT_LEFT: Left = { pose: "support" };
/** The right hand round the scabbard, just under its mouth. */
const SCABBARD: Right = { pose: "grip", sheath: true };
/** The right hand on the handle behind the left, for the two-handed cuts. */
const HILT_RIGHT: Right = { pose: "grip", pull: 0.158 };

/** How far the blade stands out of the scabbard at rest: the collar shows. */
const EASED = 0.028;
/** Out of the scabbard altogether. */
const DRAWN = 0.8;

/**
 * At rest the sword is in its scabbard at the right hip, the left hand on the handle and the right on the
 * scabbard, the handle reaching up and away across the view: ready for the draw that is the first cut.
 */
const KATANA_REST: Look = { at: [0.7, 0.735], far: 0.46, point: -33, lean: -34, roll: 172 };

/** Drawn and shown, the arm out to the left and the blade across the view to the lower right. */
const PRESENT: Look = { at: [0.385, 0.6], far: 0.47, point: -21, lean: -12, roll: 186 };

/**
 * After a cut nothing more follows: the sword comes back up from below, is shown along its length, the
 * scabbard is brought to its point and it slides home. `t` is when it comes into view.
 */
function sheathe(t: number, from?: Look): { look: [number, Look][]; right: Keys<Right>; sheathPull: Keys<number>; sheathPark: Keys<number> } {
  const start = from ?? { at: [0.5, 1.16], far: 0.45, point: -8, lean: -4, roll: 184 };
  return {
    look: [
      [t, start], [t + 0.09, { at: [0.54, 0.88], far: 0.46, point: -6, lean: -4, roll: 184 }],
      [t + 0.19, { at: [0.5, 0.74], far: 0.47, point: -5, lean: -5, roll: 185 }], [t + 0.32, but(PRESENT, { at: [0.415, 0.64], point: -13 })],
      [t + 0.46, but(PRESENT, { at: [0.385, 0.6] })], [t + 0.8, but(PRESENT, { at: [0.385, 0.606], point: -22 })],
      [t + 0.9, but(PRESENT, { at: [0.41, 0.62], point: -24, lean: -16 })],
      [t + 1.0, but(KATANA_REST, { at: [0.62, 0.692], point: -30, lean: -28 })], [t + 1.07, but(KATANA_REST, { at: [0.705, 0.752], point: -35 })],
      [t + 1.22, KATANA_REST],
    ],
    // The right hand lets go of the handle out of sight and fetches the scabbard.
    right: [[t - 0.02, SCABBARD]],
    sheathPull: [[t, DRAWN], [t + 0.74, 0.72], [t + 0.99, 0.02], [t + 1.03, 0], [t + 1.2, EASED]],
    sheathPark: [[t, 1], [t + 0.52, 1], [t + 0.76, 0]],
  };
}
/** From coming into view to at rest. */
const SHEATHE = 1.22;

/** The first cut is the draw: off the hip and across to the upper left in a tenth of a second. */
const DRAW_CUT = (() => {
  const back = sheathe(0.78);
  return clip(0.78 + SHEATHE, HILT, {
    contact: 0.075,
    look: [
      [0, KATANA_REST], [0.025, but(KATANA_REST, { at: [0.68, 0.742], point: -26 })],
      [0.06, { at: [0.47, 0.64], far: 0.5, point: 14, lean: 12, roll: 196 }], [0.095, { at: [0.12, 0.74], far: 0.5, point: 84, lean: 52, roll: 216 }],
      [0.14, { at: [-0.12, 0.84], far: 0.48, point: 118, lean: 50, roll: 226 }], [0.3, { at: [-0.2, 0.95], far: 0.46, point: 110, lean: 40, roll: 226 }],
      [0.7, { at: [0.3, 1.45], far: 0.45, point: 10, lean: 0, roll: 190 }], ...back.look,
    ],
    right: [[0, SCABBARD], ...back.right],
    sheathPull: [[0, EASED], [0.02, 0.1], [0.06, DRAWN], ...back.sheathPull],
    sheathPark: [[0, 0], [0.03, 0], [0.12, 1], ...back.sheathPark],
  });
})();

/** Waiting off the left edge with both hands on the handle, the blade standing up. */
const LEFT_READY: Look = { at: [0.05, 0.53], far: 0.5, point: 96, lean: 40, roll: 216 };

/** Flat from left to right in both hands, ending with the blade upright at the right edge. */
const LEVEL_CUT = (() => {
  const back = sheathe(1.02, { at: [0.86, 0.98], far: 0.46, point: 22, lean: 6, roll: 190 });
  return clip(1.02 + SHEATHE, HILT, {
    contact: 0.215,
    look: [
      [0, { at: [-0.1, 0.66], far: 0.48, point: 100, lean: 46, roll: 218 }], [0.06, LEFT_READY], [0.13, { at: [0.12, 0.44], far: 0.5, point: 140, lean: 28, roll: 200 }],
      [0.165, { at: [0.15, 0.47], far: 0.5, point: 148, lean: 24, roll: 180 }], [0.19, { at: [0.32, 0.57], far: 0.54, point: 148, lean: 44, roll: 110 }],
      [0.215, { at: [0.56, 0.66], far: 0.56, point: 110, lean: 66, roll: 60 }], [0.24, { at: [0.82, 0.74], far: 0.52, point: 34, lean: 40, roll: 24 }], [0.275, { at: [1.1, 0.95], far: 0.48, point: 8, lean: 20, roll: 8 }],
      [0.36, { at: [1.04, 0.98], far: 0.46, point: 58, lean: 52, roll: 24 }], [0.44, { at: [0.945, 0.86], far: 0.46, point: 84, lean: 58, roll: 40 }],
      [0.78, { at: [0.94, 0.85], far: 0.46, point: 86, lean: 58, roll: 44 }], [0.9, { at: [0.93, 0.92], far: 0.46, point: 62, lean: 34, roll: 100 }],
      ...back.look.slice(0, 1), [1.12, { at: [0.6, 0.84], far: 0.46, point: 6, lean: 2, roll: 182 }], ...back.look.slice(2),
    ],
    right: [[0, HILT_RIGHT], [0.8, HILT_RIGHT], [0.92, SCABBARD]],
    sheathPull: [[0, DRAWN], ...back.sheathPull],
    sheathPark: [[0, 1], ...back.sheathPark],
  });
})();

/** Both arms up over the right shoulder, then down through the middle to the lower left. */
const FALLING_CUT = (() => {
  const back = sheathe(0.9);
  return clip(0.9 + SHEATHE, HILT, {
    contact: 0.225,
    look: [
      [0, { at: [0.945, 0.86], far: 0.46, point: 84, lean: 58, roll: 40 }], [0.05, { at: [0.88, 0.7], far: 0.46, point: 86, lean: 30, roll: 60 }],
      [0.1, { at: [0.83, 0.32], far: 0.46, point: 78, lean: 4, roll: 100 }], [0.16, { at: [0.84, 0.2], far: 0.46, point: 72, lean: -14, roll: 120 }],
      [0.195, { at: [0.76, 0.3], far: 0.48, point: 66, lean: 6, roll: 130 }], [0.22, { at: [0.42, 0.58], far: 0.54, point: 47, lean: 34, roll: 150 }],
      [0.25, { at: [0.12, 0.98], far: 0.52, point: 20, lean: 34, roll: 165 }], [0.3, { at: [0.0, 1.3], far: 0.48, point: -8, lean: 14, roll: 176 }],
      [0.8, { at: [0.3, 1.5], far: 0.45, point: -4, lean: 0, roll: 184 }], ...back.look,
    ],
    right: [[0, HILT_RIGHT], [0.35, HILT_RIGHT], [0.6, SCABBARD]],
    sheathPull: [[0, DRAWN], ...back.sheathPull],
    sheathPark: [[0, 1], ...back.sheathPark],
  });
})();

/** Up from below in one hand, from the lower right to the upper left. */
const RISING_CUT = (() => {
  const back = sheathe(0.86);
  return clip(0.86 + SHEATHE, HILT, {
    contact: 0.2,
    look: [
      [0, { at: [0.42, 1.3], far: 0.46, point: -20, lean: 20, roll: 176 }], [0.08, { at: [0.66, 0.96], far: 0.46, point: -28, lean: 34, roll: 170 }],
      [0.15, { at: [0.64, 0.84], far: 0.47, point: -20, lean: 40, roll: 172 }], [0.185, { at: [0.48, 0.74], far: 0.52, point: 26, lean: 44, roll: 190 }],
      [0.215, { at: [0.14, 0.66], far: 0.52, point: 82, lean: 44, roll: 212 }], [0.26, { at: [-0.12, 0.62], far: 0.48, point: 112, lean: 46, roll: 224 }],
      [0.4, { at: [-0.18, 0.8], far: 0.46, point: 108, lean: 42, roll: 224 }], [0.78, { at: [0.3, 1.45], far: 0.45, point: 6, lean: 0, roll: 190 }], ...back.look,
    ],
    right: [[0, SCABBARD], ...back.right],
    sheathPull: [[0, DRAWN], ...back.sheathPull],
    sheathPark: [[0, 1], ...back.sheathPark],
  });
})();

/** Straight overhead in both hands, a breath, then down the middle of the view. */
const HEAVY_CUT = (() => {
  const back = sheathe(1.0);
  return clip(1.0 + SHEATHE, HILT, {
    contact: 0.26,
    look: [
      [0, KATANA_REST], [0.045, { at: [0.62, 0.42], far: 0.42, point: 24, lean: -20, roll: 176 }], [0.085, { at: [0.56, 0.24], far: 0.4, point: 34, lean: -34, roll: 168 }],
      [0.19, { at: [0.55, 0.21], far: 0.4, point: 40, lean: -38, roll: 164 }], [0.225, { at: [0.53, 0.3], far: 0.43, point: 66, lean: -8, roll: 140 }],
      [0.25, { at: [0.5, 0.52], far: 0.5, point: 82, lean: 40, roll: 104 }], [0.285, { at: [0.48, 1.05], far: 0.52, point: 78, lean: 74, roll: 96 }],
      [0.34, { at: [0.47, 1.45], far: 0.48, point: 20, lean: 60, roll: 150 }], [0.92, { at: [0.46, 1.5], far: 0.45, point: -4, lean: 0, roll: 184 }], ...back.look,
    ],
    right: [[0, SCABBARD], [0.04, SCABBARD], [0.09, HILT_RIGHT], [0.4, HILT_RIGHT], [0.7, SCABBARD]],
    sheathPull: [[0, EASED], [0.05, DRAWN], ...back.sheathPull],
    sheathPark: [[0, 0], [0.03, 0], [0.09, 1], ...back.sheathPark],
  });
})();

const OPEN: Fingers = [0.55, 1, 1, 1, 1];
const LOOSE: Fingers = [0.2, 0.45, 0.5, 0.5, 0.45];
const SHUT: Fingers = [0, 0, 0, 0, 0];

/** The equip: brought up in its scabbard by the right hand alone; the left comes over and takes the handle, a finger at a time. */
const KATANA_DRAW = clip(1.02, HILT, {
  look: [
    [0, { at: [0.74, 1.22], far: 0.44, point: 4, lean: -20, roll: 172 }], [0.08, { at: [0.68, 0.92], far: 0.46, point: -2, lean: -26, roll: 172 }],
    [0.18, { at: [0.7, 0.695], far: 0.46, point: -24, lean: -34, roll: 172 }], [0.26, but(KATANA_REST, { at: [0.7, 0.702], point: -34 })],
    [0.5, but(KATANA_REST, { at: [0.7, 0.712], point: -35 })], [0.68, but(KATANA_REST, { at: [0.695, 0.752], point: -34 })], [0.82, but(KATANA_REST, { at: [0.695, 0.727] })], [1.02, KATANA_REST],
  ],
  right: [[0, SCABBARD]],
  sheathPull: [[0, 0], [0.72, 0], [0.8, EASED]],
  sheathPark: [[0, 0]],
  // The left hand's way in from below, held open over the handle, then closing on it.
  away: [[0, 1], [0.42, 1], [0.62, 0.32], [0.72, 0]],
  leftFingers: [[0, LOOSE], [0.4, OPEN], [0.62, OPEN], [0.68, [0, 1, 0.6, 0.4, 0.3]], [0.8, [0, 0.55, 0, 0, 0]], [0.95, SHUT]],
  cues: [[0.14, "air"], [0.72, "latch"]],
});

/**
 * The inspect: brought up level in both hands and drawn slowly across the view, the edge rolled up to
 * the light, spun round the hand, held high, dropped low and spun back, lowered, raised to the finish
 * and slid home, and the fingers opened and closed on the handle.
 */
const KATANA_INSPECT = clip(7.3, HILT, {
  look: [
    [0, KATANA_REST], [0.09, but(KATANA_REST, { at: [0.66, 0.727] })], [0.19, { at: [0.56, 0.75], far: 0.44, point: -12, lean: -12, roll: 180 }],
    [0.29, { at: [0.4, 0.61], far: 0.46, point: -5, lean: -2, roll: 184 }], [0.39, { at: [0.33, 0.63], far: 0.47, point: 2, lean: 0, roll: 186 }],
    [0.49, { at: [0.265, 0.745], far: 0.47, point: 5, lean: 0, roll: 188 }], [0.7, { at: [0.275, 0.735], far: 0.47, point: 2, lean: 0, roll: 186 }],
    [1.05, { at: [0.235, 0.71], far: 0.47, point: 2, lean: 0, roll: 184 }], [1.4, { at: [0.2, 0.7], far: 0.47, point: 2, lean: 0, roll: 182 }],
    [1.62, { at: [0.15, 0.68], far: 0.47, point: 3, lean: 0, roll: 176 }], [1.8, { at: [0.09, 0.64], far: 0.5, point: 1, lean: 8, roll: 160 }],
    [1.92, { at: [0.08, 0.6], far: 0.56, point: 4, lean: 16, roll: 150 }], [2.04, { at: [0.08, 0.6], far: 0.57, point: 4, lean: 16, roll: 152 }],
    // Dropped away low, brought up handle first, one turn and a half round the hand.
    [2.12, { at: [0.09, 0.7], far: 0.54, point: 2, lean: 10, roll: 172 }], [2.2, { at: [0.12, 0.86], far: 0.48, point: -12, lean: 0, roll: 184 }],
    [2.27, { at: [0.14, 0.9], far: 0.47, point: -88, lean: 12, roll: 190 }], [2.35, { at: [0.29, 0.84], far: 0.48, point: -130, lean: 14, roll: 190 }],
    [2.42, { at: [0.35, 0.74], far: 0.49, point: -108, lean: 14, roll: 188 }], [2.5, { at: [0.4, 0.61], far: 0.5, point: 10, lean: 16, roll: 184 }],
    [2.57, { at: [0.4, 0.6], far: 0.5, point: 122, lean: 16, roll: 184 }], [2.65, { at: [0.42, 0.62], far: 0.5, point: 212, lean: 16, roll: 184 }],
    [2.72, { at: [0.45, 0.68], far: 0.5, point: 322, lean: 16, roll: 184 }], [2.8, { at: [0.46, 0.72], far: 0.5, point: 412, lean: 18, roll: 186 }],
    [2.87, { at: [0.35, 0.5], far: 0.49, point: 412, lean: 4, roll: 188 }], [2.95, { at: [0.335, 0.34], far: 0.47, point: 432, lean: -12, roll: 196 }],
    [3.05, { at: [0.34, 0.3], far: 0.47, point: 440, lean: -16, roll: 198 }], [3.32, { at: [0.345, 0.285], far: 0.47, point: 442, lean: -16, roll: 198 }],
    // Whipped down to low on the left, the point swaying.
    [3.41, { at: [0.33, 0.46], far: 0.49, point: 420, lean: 24, roll: 196 }], [3.49, { at: [0.27, 0.86], far: 0.5, point: 418, lean: 62, roll: 190 }],
    [3.62, { at: [0.265, 0.85], far: 0.5, point: 424, lean: 58, roll: 190 }], [3.92, { at: [0.265, 0.855], far: 0.5, point: 418, lean: 60, roll: 190 }],
    [4.03, { at: [0.25, 0.83], far: 0.5, point: 412, lean: 44, roll: 188 }], [4.17, { at: [0.24, 0.92], far: 0.49, point: 382, lean: 30, roll: 186 }],
    // Handle up, then round the other hand's breadth again and swung up.
    [4.24, { at: [0.2, 0.92], far: 0.48, point: 282, lean: 14, roll: 188 }], [4.32, { at: [0.25, 0.92], far: 0.48, point: 266, lean: 14, roll: 188 }],
    [4.4, { at: [0.4, 0.86], far: 0.49, point: 390, lean: 20, roll: 186 }], [4.48, { at: [0.46, 0.78], far: 0.5, point: 450, lean: 16, roll: 184 }],
    [4.55, { at: [0.47, 0.73], far: 0.5, point: 540, lean: 14, roll: 184 }], [4.63, { at: [0.48, 0.68], far: 0.5, point: 630, lean: 14, roll: 184 }],
    [4.7, { at: [0.42, 0.51], far: 0.5, point: 676, lean: 10, roll: 184 }], [4.78, { at: [0.385, 0.46], far: 0.5, point: 720, lean: 6, roll: 182 }],
    [4.85, { at: [0.385, 0.48], far: 0.48, point: 750, lean: -4, roll: 182 }], [4.95, { at: [0.45, 0.49], far: 0.47, point: 784, lean: -10, roll: 184 }],
    // Lowered across the bottom, then raised to the finish.
    [5.05, { at: [0.63, 0.8], far: 0.46, point: 716, lean: -10, roll: 186 }], [5.15, { at: [0.68, 0.92], far: 0.45, point: 713, lean: -12, roll: 186 }],
    [5.4, { at: [0.655, 0.93], far: 0.45, point: 713, lean: -12, roll: 186 }], [5.7, { at: [0.55, 0.88], far: 0.46, point: 713, lean: -10, roll: 186 }],
    [5.95, { at: [0.4, 0.72], far: 0.47, point: 711, lean: -8, roll: 186 }], [6.15, { at: [0.33, 0.44], far: 0.47, point: 698, lean: -8, roll: 186 }],
    [6.28, { at: [0.31, 0.33], far: 0.47, point: 695, lean: -8, roll: 186 }], [6.42, { at: [0.312, 0.325], far: 0.47, point: 694, lean: -8, roll: 186 }],
    [6.54, { at: [0.46, 0.45], far: 0.46, point: 680, lean: -22, roll: 180 }], [6.64, but(KATANA_REST, { at: [0.67, 0.712], point: 688 })],
    [6.72, but(KATANA_REST, { at: [0.702, 0.752], point: 685 })], [6.85, but(KATANA_REST, { point: 687 })], [7.3, but(KATANA_REST, { point: 687 })],
  ],
  right: [[0, SCABBARD]],
  // The sword turns round the hand, not the hand with it.
  twirl: [[0, 0], [2.42, 0], [2.8, 360], [4.36, 360], [4.72, 720]],
  sheathPull: [[0, EASED], [0.2, 0], [0.72, 0.01], [0.95, 0.14], [1.25, 0.38], [1.55, 0.72], [6.3, 0.72], [6.6, 0.02], [6.64, 0], [6.78, EASED]],
  sheathPark: [[0, 0], [1.42, 0], [1.72, 1], [6.24, 1], [6.42, 0]],
  leftFingers: [[0, SHUT], [2.38, SHUT], [2.48, OPEN], [2.74, OPEN], [2.82, SHUT], [4.36, SHUT], [4.45, OPEN], [4.64, OPEN], [4.72, SHUT],
    [6.74, SHUT], [6.86, OPEN], [6.98, [0.5, 1, 0.9, 0.8, 0.7]], [7.08, [0, 1, 0.5, 0.2, 0]], [7.2, [0, 0.5, 0, 0, 0]], [7.3, SHUT]],
  away: [[0, 0], [6.74, 0], [6.88, 0.12], [7.0, 0.1], [7.12, 0]],
  cues: [[0.76, "latch"], [1.5, "air"], [2.5, "air"], [2.66, "air"], [3.42, "air"], [4.46, "air"], [4.6, "air"], [4.98, "air"], [6.1, "air"], [6.5, "air"], [6.63, "latch"]],
});

export const KATANA: Moves = {
  reload: {}, hold: SCABBARD, rest: HILT_LEFT, eased: EASED, look: { keys: path([[0, KATANA_REST]]), anchor: HILT },
  swings: { clips: [DRAW_CUT.clip, LEVEL_CUT.clip, FALLING_CUT.clip, RISING_CUT.clip], seconds: 0.62, each: [DRAW_CUT.seconds, LEVEL_CUT.seconds, FALLING_CUT.seconds, RISING_CUT.seconds] },
  heavy: HEAVY_CUT.clip, heavySeconds: HEAVY_CUT.seconds,
  draw: KATANA_DRAW.clip, drawSeconds: KATANA_DRAW.seconds, inspect: [KATANA_INSPECT],
};
/** Seconds after a cut by which the katana is back in its scabbard: the next cut draws it again. */
export const KATANA_SHEATHED = 0.78 + SHEATHE - 0.25;

// ---------------------------------------------------------------------------- butterfly knife

/** The pins the blade and handles turn about. The path follows these: they are what a flip turns round. */
const PIN = new THREE.Vector3(0, 0, -0.07);
/** The clasp round both handles, and the thumb and index on the end of one. */
const FIST: Right = { pose: "grip" };
const PINCHED: Right = { pose: "pinch" };
const BELT: Left = { pose: "support", belt: true };

/**
 * One moment of a flip: the time, how far the blade is folded on the handle in the hand (0 open .. 1 shut),
 * how far the other handle is folded on the blade, and the whole knife's turn round its pins
 * (degrees counter-clockwise on the screen, counting on through whole turns).
 */
type Rays = readonly [t: number, fold: number, free: number, spin: number];

/** The handles' tracks, told apart by which of them is in the hand at the time. */
function turns(keys: readonly Rays[], seconds: number) {
  return { fold: keys.map(([t, v]): [number, number] => [t / seconds, v]), free: keys.map(([t, , v]): [number, number] => [t / seconds, v]), spin: keys.map(([t, , , v]): [number, number] => [t / seconds, v]) };
}

/** Held low on the right, the blade across the view up to the left, the hand over it with the thumb along the near side. */
const KNIFE_REST: Look = { at: [0.685, 0.765], far: 0.42, point: 156, lean: 14, roll: -6 };
/** Just past it, as it is let down and before it settles. */
const KNIFE_LET_DOWN = but(KNIFE_REST, { at: [0.687, 0.782], point: 158 });
/** Upright in the hand and flat to the eye. */
const UPRIGHT: Look = { at: [0.61, 0.52], far: 0.42, point: 96, lean: 6, roll: 4 };

/** Fingers closed on the handle; lifting off it from the little finger up; the open hand; the index out alone. */
const WRAP: Fingers = SHUT;
const LIFT: Fingers = [0, 0.05, 0.35, 0.6, 0.75];
const FLAT: Fingers = [0.2, 0.85, 1, 1, 1];
/** Between the two, the index coming in under the knife as it turns past. */
const RIPPLE: Fingers = [0.15, 0.4, 0.75, 0.95, 1];
const POINTING: Fingers = [0.35, 1, -0.5, -0.62, -0.7];
/** The thumb and index pinching with the rest hanging loose. */
const LOOSE_PINCH: Fingers = [0, 0, 0.2, 0.25, 0.3];

/**
 * The equip: up from below with both handles hanging, thrown open, round through a flip to the right with
 * the hand following it, and caught upright to be shown before it tips over to rest.
 */
const KNIFE_DRAW = clip(1.25, PIN, {
  aside: [0.22, 0.62, 0.06],
  look: [
    [0, { at: [0.53, 1.15], far: 0.42, point: 100, lean: 10, roll: 0 }], [0.06, { at: [0.54, 0.75], far: 0.42, point: 106, lean: 8, roll: 0 }],
    [0.12, { at: [0.6, 0.64], far: 0.42, point: 122, lean: 8, roll: 0 }], [0.17, { at: [0.545, 0.78], far: 0.42, point: 149, lean: 14, roll: -4 }],
    [0.21, { at: [0.52, 0.82], far: 0.42, point: 153, lean: 14, roll: -4 }], [0.255, { at: [0.58, 0.58], far: 0.42, point: 130, lean: 8, roll: 0 }],
    [0.3, { at: [0.72, 0.47], far: 0.42, point: 90, lean: 4, roll: 4 }], [0.34, { at: [0.826, 0.5], far: 0.42, point: 56, lean: 2, roll: 6 }],
    [0.38, { at: [0.88, 0.52], far: 0.42, point: 45, lean: 0, roll: 8 }], [0.42, { at: [0.912, 0.575], far: 0.42, point: 41, lean: 0, roll: 8 }],
    [0.48, { at: [0.9, 0.56], far: 0.42, point: 43, lean: 0, roll: 8 }], [0.535, { at: [0.79, 0.44], far: 0.42, point: 68, lean: 2, roll: 6 }],
    [0.59, { at: [0.605, 0.5], far: 0.42, point: 106, lean: 5, roll: 2 }], [0.65, { at: [0.608, 0.515], far: 0.42, point: 97, lean: 6, roll: 4 }],
    [0.72, UPRIGHT], [0.86, { at: [0.614, 0.51], far: 0.42, point: 97, lean: 8, roll: 2 }],
    [0.93, { at: [0.575, 0.53], far: 0.43, point: 118, lean: 30, roll: -12 }], [0.98, { at: [0.58, 0.6], far: 0.43, point: 140, lean: 24, roll: -12 }],
    [1.05, { at: [0.64, 0.69], far: 0.42, point: 152, lean: 16, roll: -8 }], [1.12, KNIFE_LET_DOWN], [1.25, KNIFE_REST],
  ],
  held: [[0, 1], [0.19, 0]],
  knife: [[0, 0.95, 0.97, 0], [0.06, 0.94, 0.96, 0], [0.12, 0.27, 0.36, 0], [0.17, 0.03, 0.06, 0], [0.21, 0.01, 0.12, 0], [0.255, 0.06, 0.31, 0], [0.3, 0.07, 0.45, 0], [0.34, 0.2, 0.58, 0], [0.38, 0.5, 0.73, 0],
    [0.42, 0.78, 0.95, 0], [0.48, 0.8, 0.97, 0], [0.535, 0.55, 0.78, 0], [0.59, 0.1, 0.12, 0], [0.63, 0, 0, 0]],
  right: [[0, FIST]],
  fingers: [[0, WRAP], [0.05, LIFT], [0.12, LIFT], [0.17, WRAP], [0.24, LIFT], [0.34, WRAP], [0.48, WRAP], [0.54, LIFT], [0.59, [0, 0.1, 0.55, 0.85, 1]], [0.66, WRAP]],
  away: [[0, 1], [0.78, 1], [1.02, 0]],
  cues: [[0.05, "air"], [0.15, "clack"], [0.19, "clack"], [0.36, "air"], [0.43, "clack"], [0.56, "air"], [0.6, "clack"], [0.63, "latch"]],
});

/**
 * The way back from a stab, which is a trick of its own: the knife is let go of and turned round the thumb and
 * index twice, drawn into the fist shut, thrown out over the back of the hand and caught upright, then
 * tipped over to rest. `t` is when it starts; `x` and `y` move where it is done.
 */
function flourish(t: number, x: number, y: number, tilt: number) {
  const at = (dt: number, u: number, v: number, point: number, lean = 4, roll = 0, far = 0.42): [number, Look] => [t + dt, { at: [u + x, v + y], far, point, lean, roll: roll + tilt }];
  const k = <T>(keys: [number, T][]) => keys.map(([dt, v]): [number, T] => [t + dt, v]);
  return {
    look: [
      at(0, 0.756, 0.69, 150, 34, -10, 0.44), at(0.07, 0.762, 0.68, 142, 28, -8, 0.44), at(0.13, 0.768, 0.56, 104, 12), at(0.17, 0.784, 0.46, 96, 8), at(0.22, 0.764, 0.47, 96, 6), at(0.28, 0.725, 0.64, 96, 6),
      at(0.33, 0.715, 0.76, 96, 6), at(0.37, 0.75, 0.74, 96, 6), at(0.41, 0.788, 0.64, 96, 4), at(0.45, 0.836, 0.57, 96, 4), at(0.49, 0.84, 0.5, 96, 4), at(0.54, 0.79, 0.475, 96, 4),
      at(0.6, 0.735, 0.47, 92, 4), at(0.65, 0.745, 0.505, 82, 6), at(0.69, 0.77, 0.55, 76, 14), at(0.75, 0.81, 0.6, 72, 26), at(0.81, 0.856, 0.475, 63, 6), at(0.85, 0.842, 0.45, 67, 2),
      ...([[0.89, { at: [0.735, 0.385], far: 0.42, point: 90, lean: 2, roll: 2 }], [0.93, { at: [0.68, 0.41], far: 0.42, point: 102, lean: 4, roll: 4 }], [0.97, { at: [0.648, 0.46], far: 0.42, point: 108, lean: 5, roll: 4 }],
        [1.03, { at: [0.645, 0.475], far: 0.42, point: 106, lean: 6, roll: 4 }], [1.17, { at: [0.64, 0.46], far: 0.42, point: 104, lean: 8, roll: 2 }], [1.25, { at: [0.59, 0.51], far: 0.43, point: 122, lean: 28, roll: -10 }],
        [1.31, { at: [0.585, 0.59], far: 0.43, point: 142, lean: 22, roll: -12 }], [1.38, { at: [0.64, 0.69], far: 0.42, point: 152, lean: 16, roll: -8 }],
        [1.45, KNIFE_LET_DOWN], [1.58, KNIFE_REST]] as [number, Look][]).map(([dt, look]): [number, Look] => [t + dt, look]),
    ],
    // Let go of as it swings past upright, held again once it is shut.
    loose: k([[0.05, 0], [0.14, 1], [0.58, 1], [0.67, 0]]),
    hand: k<Aim>([[0, { dir: 172, lean: 28, roll: 78 }], [0.13, { dir: 168, lean: 28, roll: 76 }], [0.22, { dir: 154, lean: 30, roll: 68 }], [0.33, { dir: 176, lean: 26, roll: 78 }], [0.41, { dir: 166, lean: 26, roll: 66 }],
      [0.49, { dir: 146, lean: 22, roll: 34 }], [0.56, { dir: 136, lean: 26, roll: 30 }], [0.66, { dir: 124, lean: 36, roll: 56 }]]),
    rests: k([[0, 0], [0.42, 0], [0.49, 0.8], [0.56, 0.8], [0.63, 0]]),
    held: k([[0, 0]]),
    knife: [[t, 0, 0, 0], [t + 0.07, 0, 0.02, 0], [t + 0.13, 0.02, 0.06, -28], [t + 0.17, 0.03, 0.12, -52], [t + 0.22, 0.05, 0.2, -46], [t + 0.28, 0.2, 0.32, 58], [t + 0.33, 1 / 3, 1 / 3, 116], [t + 0.37, 1 / 3, 1 / 3, 156],
      [t + 0.41, 1 / 3, 1 / 3, 208], [t + 0.45, 1 / 3, 1 / 3, 262], [t + 0.49, 1 / 3, 1 / 3, 326], [t + 0.54, 0.36, 0.4, 384], [t + 0.6, 0.6, 0.72, 374], [t + 0.65, 0.92, 0.95, 362], [t + 0.69, 1, 1, 360], [t + 0.76, 1, 1, 360],
      [t + 0.81, 0.7, 0.82, 360], [t + 0.85, 0.62, 0.78, 360], [t + 0.89, 0.4, 0.34, 360], [t + 0.93, 0.18, 0.3, 360], [t + 0.965, 0, 0.04, 360], [t + 0.98, 0, 0, 360]] as Rays[],
    right: k<Right>([[0.02, FIST], [0.12, PINCHED], [0.58, PINCHED], [0.68, FIST]]),
    fingers: k<Fingers>([[0, WRAP], [0.08, LIFT], [0.16, LOOSE_PINCH], [0.42, LOOSE_PINCH], [0.49, FLAT], [0.56, RIPPLE], [0.64, LIFT], [0.7, WRAP], [0.8, WRAP], [0.86, LIFT], [0.92, [0, 0.1, 0.55, 0.85, 1]], [1.0, WRAP]]),
    away: k([[-0.05, 0], [0.12, 0.9], [1.1, 0.9], [1.34, 0]]),
    cues: k<BladeCue>([[0.17, "clack"], [0.3, "air"], [0.46, "air"], [0.62, "clack"], [0.68, "clack"], [0.84, "air"], [0.94, "clack"], [0.98, "latch"]]),
    end: t + 1.58,
  };
}
type Back = ReturnType<typeof flourish>;
/** A stab: `look` up to contact and after, then `back`. */
function stab(contact: number, look: Shots, back: Back, away: Keys<number> = [[0, 0]]) {
  return clip(back.end, PIN, {
    contact, look: [...look, ...back.look], knife: [[0, 0, 0, 0], ...back.knife], right: [[0, FIST], ...back.right], fingers: [[0, WRAP], ...back.fingers],
    held: back.held, loose: [[0, 0], ...back.loose], hand: back.hand, rests: back.rests, away: [...away, ...back.away], cues: back.cues,
  });
}

/** Pulled back off the right edge, then driven in across the view from the right, point first. */
const KNIFE_THRUST = stab(0.135, [
  [0, KNIFE_REST], [0.05, { at: [0.9, 0.82], far: 0.4, point: 166, lean: 8, roll: -14 }], [0.085, { at: [0.98, 0.7], far: 0.4, point: 174, lean: 12, roll: -30 }],
  [0.13, { at: [0.74, 0.52], far: 0.5, point: 177, lean: 24, roll: -46 }], [0.165, { at: [0.67, 0.51], far: 0.53, point: 172, lean: 32, roll: -44 }],
  [0.23, { at: [0.7, 0.6], far: 0.48, point: 152, lean: 38, roll: -26 }], [0.3, { at: [0.745, 0.665], far: 0.45, point: 149, lean: 38, roll: -16 }],
], flourish(0.38, -0.085, 0, 0));

/** Fingers thrown open as a handle swings home: the little one widest. */
const CATCHING: Fingers = [0, 0.1, 0.55, 0.85, 1];

/**
 * Hacked down to the left and stopped with the fist low, the blade standing out of it. Coming back, one handle
 * is let fall and the knife goes round the thumb and index as the hand crosses the view; it is shut in the fist
 * and thrown open.
 */
const KNIFE_SWEEP = clip(2.08, PIN, {
  contact: 0.15, aside: [0.66, 1.62, 0.03],
  look: [
    [0, KNIFE_REST], [0.045, { at: [0.69, 0.6], far: 0.42, point: 128, lean: 16, roll: -4 }], [0.085, { at: [0.64, 0.48], far: 0.43, point: 104, lean: 10, roll: 4 }],
    [0.14, { at: [0.33, 0.7], far: 0.5, point: 72, lean: 44, roll: 26 }], [0.175, { at: [0.29, 0.82], far: 0.5, point: 58, lean: 42, roll: 32 }],
    [0.25, { at: [0.42, 0.67], far: 0.47, point: 64, lean: 36, roll: 22 }], [0.33, { at: [0.438, 0.63], far: 0.46, point: 69, lean: 34, roll: 18 }], [0.45, { at: [0.44, 0.622], far: 0.45, point: 70, lean: 32, roll: 16 }],
    [0.51, { at: [0.456, 0.55], far: 0.43, point: 98, lean: 12, roll: 6 }], [0.55, { at: [0.474, 0.58], far: 0.42, point: 113, lean: 10, roll: 2 }], [0.59, { at: [0.47, 0.655], far: 0.42, point: 138, lean: 12, roll: 0 }],
    [0.63, { at: [0.555, 0.685], far: 0.42, point: 126, lean: 8, roll: 0 }], [0.67, { at: [0.615, 0.675], far: 0.42, point: 113, lean: 6, roll: 0 }], [0.755, { at: [0.62, 0.65], far: 0.42, point: 112, lean: 5, roll: 0 }],
    [0.8, { at: [0.613, 0.66], far: 0.42, point: 112, lean: 5, roll: 0 }], [0.845, { at: [0.588, 0.72], far: 0.42, point: 112, lean: 5, roll: 0 }], [0.885, { at: [0.6, 0.705], far: 0.42, point: 112, lean: 5, roll: 0 }],
    [0.93, { at: [0.672, 0.7], far: 0.42, point: 112, lean: 5, roll: 0 }], [0.97, { at: [0.668, 0.63], far: 0.42, point: 109, lean: 4, roll: 0 }], [1.01, { at: [0.676, 0.625], far: 0.42, point: 106, lean: 4, roll: 0 }],
    [1.055, { at: [0.668, 0.7], far: 0.42, point: 110, lean: 6, roll: 0 }], [1.1, { at: [0.66, 0.72], far: 0.42, point: 121, lean: 8, roll: 0 }], [1.14, { at: [0.678, 0.71], far: 0.42, point: 116, lean: 12, roll: 2 }],
    [1.19, { at: [0.684, 0.675], far: 0.42, point: 102, lean: 14, roll: 4 }], [1.25, { at: [0.67, 0.61], far: 0.42, point: 96, lean: 4, roll: 4 }], [1.3, { at: [0.674, 0.595], far: 0.42, point: 96, lean: 3, roll: 4 }],
    [1.345, { at: [0.664, 0.595], far: 0.42, point: 107, lean: 4, roll: 2 }], [1.4, { at: [0.66, 0.58], far: 0.42, point: 105, lean: 5, roll: 2 }], [1.55, { at: [0.666, 0.565], far: 0.42, point: 103, lean: 7, roll: 2 }],
    [1.66, { at: [0.65, 0.595], far: 0.43, point: 114, lean: 28, roll: -8 }], [1.75, { at: [0.636, 0.645], far: 0.43, point: 132, lean: 22, roll: -10 }], [1.84, { at: [0.655, 0.71], far: 0.42, point: 150, lean: 16, roll: -8 }],
    [1.93, KNIFE_LET_DOWN], [2.08, KNIFE_REST],
  ],
  held: [[0, 0]],
  loose: [[0, 0], [0.54, 0], [0.62, 1], [1.05, 1], [1.13, 0]],
  hand: [[0, { dir: 146, lean: 28, roll: 78 }], [0.6, { dir: 142, lean: 28, roll: 78 }], [0.7, { dir: 146, lean: 28, roll: 72 }], [0.8, { dir: 152, lean: 28, roll: 74 }], [0.86, { dir: 162, lean: 26, roll: 80 }], [0.94, { dir: 140, lean: 30, roll: 70 }],
    [1.02, { dir: 134, lean: 32, roll: 64 }], [1.12, { dir: 142, lean: 34, roll: 68 }]],
  rests: [[0, 0]],
  right: [[0, FIST], [0.5, FIST], [0.6, PINCHED], [1.05, PINCHED], [1.14, FIST]],
  knife: [[0, 0, 0, 0], [0.51, 0, 0, 0], [0.55, 0, 0.03, 0], [0.59, 0.07, 0.3, 0], [0.63, 0.03, 0.55, 0], [0.67, 0.03, 0.38, 4], [0.71, 0.14, 0.3, 40], [0.755, 1 / 3, 1 / 3, 132], [0.8, 1 / 3, 1 / 3, 192], [0.845, 1 / 3, 1 / 3, 290],
    [0.885, 1 / 3, 1 / 3, 350], [0.93, 1 / 3, 1 / 3, 424], [0.97, 1 / 3, 1 / 3, 490], [1.01, 0.4, 0.42, 530], [1.055, 0.62, 0.8, 580], [1.1, 0.88, 0.94, 660], [1.14, 1, 1, 720], [1.19, 1, 0.96, 720],
    [1.25, 0.7, 0.4, 720], [1.3, 0.3, 0.36, 720], [1.345, 0.04, 0.05, 720], [1.37, 0, 0, 720]],
  fingers: [[0, WRAP], [0.5, WRAP], [0.57, LIFT], [0.65, LOOSE_PINCH], [0.78, [0.08, 0.1, 0.1, 0.12, 0.18]], [0.9, LOOSE_PINCH], [1.02, LIFT], [1.12, [0, 0.05, 0.2, 0.2, 0.2]], [1.18, WRAP], [1.25, LIFT], [1.31, CATCHING], [1.42, WRAP]],
  away: [[0, 0], [0.09, 0.55], [0.5, 0.55], [0.7, 0.95], [1.6, 0.95], [1.84, 0]],
  cues: [[0.58, "clack"], [0.66, "clack"], [0.78, "air"], [0.94, "air"], [1.1, "clack"], [1.14, "clack"], [1.27, "air"], [1.345, "clack"], [1.38, "latch"]],
});

/**
 * Across to the left, then back level with the arm sweeping wide and the point trailing. Coming back, the shut
 * handles are swung out ahead of the open hand, turned over its palm as it comes round to face the eye, dropped
 * shut into the fist and flicked open palm down.
 */
const KNIFE_BACKHAND = clip(1.95, PIN, {
  contact: 0.145, aside: [0.5, 0.86, 0.09],
  look: [
    [0, KNIFE_REST], [0.035, { at: [0.45, 0.6], far: 0.42, point: 128, lean: 14, roll: -16 }], [0.075, { at: [0.33, 0.62], far: 0.43, point: 152, lean: 10, roll: -30 }],
    [0.115, { at: [0.33, 0.66], far: 0.46, point: 192, lean: 20, roll: -48 }], [0.145, { at: [0.6, 0.6], far: 0.54, point: 160, lean: 56, roll: -50 }], [0.18, { at: [0.95, 0.76], far: 0.48, point: 112, lean: 52, roll: -36 }],
    [0.25, { at: [0.94, 0.84], far: 0.44, point: 140, lean: 34, roll: -18 }], [0.36, { at: [0.88, 0.82], far: 0.43, point: 150, lean: 26, roll: -10 }],
    [0.42, { at: [0.78, 0.78], far: 0.42, point: 150, lean: 14, roll: -4 }], [0.46, { at: [0.7, 0.72], far: 0.42, point: 150, lean: 8, roll: 0 }], [0.5, { at: [0.71, 0.715], far: 0.42, point: 150, lean: 6, roll: 0 }],
    [0.54, { at: [0.785, 0.66], far: 0.41, point: 150, lean: 4, roll: 0 }], [0.585, { at: [0.828, 0.685], far: 0.41, point: 150, lean: 2, roll: 2 }], [0.63, { at: [0.845, 0.66], far: 0.41, point: 150, lean: 0, roll: 2 }],
    [0.67, { at: [0.84, 0.645], far: 0.41, point: 150, lean: 0, roll: 2 }], [0.715, { at: [0.82, 0.685], far: 0.41, point: 150, lean: 0, roll: 2 }], [0.76, { at: [0.766, 0.67], far: 0.41, point: 150, lean: 2, roll: 0 }],
    [0.8, { at: [0.69, 0.69], far: 0.41, point: 138, lean: 4, roll: 0 }], [0.85, { at: [0.648, 0.7], far: 0.42, point: 97, lean: 6, roll: 2 }], [0.89, { at: [0.65, 0.71], far: 0.42, point: 94, lean: 6, roll: 2 }],
    [0.94, { at: [0.64, 0.73], far: 0.42, point: 112, lean: 8, roll: 0 }], [0.98, { at: [0.61, 0.69], far: 0.42, point: 130, lean: 8, roll: 0 }], [1.03, { at: [0.55, 0.71], far: 0.42, point: 146, lean: 10, roll: -2 }],
    [1.09, { at: [0.54, 0.67], far: 0.42, point: 148, lean: 10, roll: -4 }], [1.15, { at: [0.57, 0.66], far: 0.42, point: 141, lean: 12, roll: -4 }], [1.28, { at: [0.575, 0.655], far: 0.42, point: 137, lean: 14, roll: -4 }],
    [1.45, { at: [0.585, 0.65], far: 0.43, point: 133, lean: 24, roll: -8 }], [1.6, { at: [0.63, 0.7], far: 0.42, point: 146, lean: 18, roll: -8 }], [1.76, KNIFE_LET_DOWN], [1.95, KNIFE_REST],
  ],
  held: [[0, 0], [0.955, 1]],
  loose: [[0, 0], [0.38, 0], [0.45, 1], [0.79, 1], [0.86, 0]],
  hand: [[0, { dir: 164, lean: 20, roll: 108 }], [0.43, { dir: 160, lean: 18, roll: 112 }], [0.48, { dir: 144, lean: 16, roll: 92 }], [0.53, { dir: 132, lean: 14, roll: 44 }], [0.585, { dir: 112, lean: 12, roll: 6 }],
    [0.67, { dir: 106, lean: 12, roll: -2 }], [0.75, { dir: 112, lean: 14, roll: 6 }], [0.8, { dir: 130, lean: 22, roll: 28 }], [0.87, { dir: 126, lean: 34, roll: 58 }]],
  rests: [[0, 0], [0.42, 0.2], [0.5, 0.6], [0.56, 1], [0.76, 1], [0.84, 0]],
  right: [[0, FIST], [0.36, FIST], [0.45, PINCHED], [0.79, PINCHED], [0.87, FIST], [0.96, FIST], [1.03, PINCHED], [1.14, PINCHED], [1.24, FIST]],
  // The turn on the palm goes the other way from the rest: over the top and to the left.
  knife: [[0, 0, 0, 0], [0.37, 0, 0, 0], [0.42, 0.35, 0.75, -20], [0.46, 0.06, 0.95, -48], [0.5, 0.04, 0.94, -30], [0.54, 0.2, 0.55, 20], [0.585, 1 / 3, 1 / 3, 130], [0.63, 1 / 3, 1 / 3, 196], [0.67, 1 / 3, 1 / 3, 236], [0.715, 1 / 3, 1 / 3, 280],
    [0.76, 0.36, 0.38, 316], [0.8, 0.5, 0.5, 344], [0.85, 0.66, 0.7, 360], [0.89, 0.74, 0.84, 360], [0.94, 1, 1, 360], [0.97, 1, 1, 360], [1.03, 0.62, 0.62, 360], [1.09, 0.18, 0.32, 360], [1.14, 0, 0.06, 360], [1.17, 0, 0, 360]],
  fingers: [[0, WRAP], [0.36, WRAP], [0.42, LIFT], [0.48, [0.2, 0.7, 0.85, 0.9, 1]], [0.56, FLAT], [0.64, RIPPLE], [0.72, FLAT], [0.79, LIFT], [0.86, WRAP], [0.95, LIFT], [1.03, LOOSE_PINCH], [1.12, LIFT], [1.26, WRAP]],
  away: [[0, 0], [0.04, 0.5], [0.4, 0.5], [0.56, 1], [1.4, 1], [1.7, 0]],
  cues: [[0.42, "clack"], [0.47, "clack"], [0.58, "air"], [0.7, "air"], [0.9, "clack"], [0.95, "clack"], [1.05, "air"], [1.14, "clack"], [1.18, "latch"]],
});

/**
 * The heavy: thrown across the body to the left and driven back to the right at the height of the throat, then
 * stopped low in the middle with the left hand on the wrist. After a breath the knife is let hang from the fingertips
 * by the end of one handle, swung up and over the raised hand, dropped into the palm shut and flicked open.
 */
const KNIFE_HEAVY = clip(2.3, PIN, {
  contact: 0.19, aside: [1.12, 1.6, 0.04],
  look: [
    [0, KNIFE_REST], [0.05, { at: [0.36, 0.62], far: 0.42, point: 150, lean: 30, roll: -20 }], [0.09, { at: [0.12, 0.6], far: 0.42, point: 60, lean: 34, roll: 20 }], [0.13, { at: [0.08, 0.5], far: 0.42, point: 4, lean: 14, roll: 30 }],
    [0.19, { at: [0.2, 0.36], far: 0.5, point: -6, lean: 26, roll: 34 }], [0.23, { at: [0.34, 0.44], far: 0.5, point: 14, lean: 40, roll: 30 }], [0.29, { at: [0.44, 0.585], far: 0.46, point: 42, lean: 40, roll: 24 }],
    [0.36, { at: [0.45, 0.6], far: 0.45, point: 46, lean: 38, roll: 22 }], [0.72, { at: [0.452, 0.605], far: 0.45, point: 46, lean: 38, roll: 22 }], [0.8, { at: [0.4, 0.64], far: 0.44, point: 62, lean: 46, roll: 18 }],
    // Hanging from the fingers by the handle's end: \`point\` is the way the handle hangs.
    [0.88, { at: [0.36, 0.7], far: 0.43, point: 200, lean: 20, roll: 6 }], [0.94, { at: [0.37, 0.78], far: 0.42, point: 246, lean: 6, roll: 0 }], [1.0, { at: [0.43, 0.84], far: 0.42, point: 262, lean: 2, roll: 0 }],
    [1.07, { at: [0.52, 0.88], far: 0.42, point: 274, lean: 0, roll: 0 }], [1.13, { at: [0.59, 0.86], far: 0.42, point: 272, lean: 0, roll: 0 }], [1.18, { at: [0.61, 0.78], far: 0.42, point: 250, lean: 0, roll: 0 }],
    [1.23, { at: [0.63, 0.635], far: 0.41, point: 220, lean: 0, roll: 0 }], [1.28, { at: [0.64, 0.56], far: 0.41, point: 192, lean: 0, roll: 0 }], [1.33, { at: [0.65, 0.46], far: 0.41, point: 168, lean: 2, roll: 0 }],
    [1.38, { at: [0.635, 0.4], far: 0.41, point: 134, lean: 2, roll: 0 }], [1.43, { at: [0.618, 0.45], far: 0.41, point: 122, lean: 2, roll: 0 }], [1.49, { at: [0.58, 0.55], far: 0.41, point: 136, lean: 4, roll: 0 }],
    [1.54, { at: [0.56, 0.67], far: 0.42, point: 176, lean: 6, roll: 0 }], [1.59, { at: [0.575, 0.65], far: 0.42, point: 172, lean: 8, roll: 0 }], [1.65, { at: [0.6, 0.62], far: 0.42, point: 166, lean: 10, roll: -2 }],
    [1.71, { at: [0.575, 0.655], far: 0.42, point: 172, lean: 10, roll: -2 }], [1.79, { at: [0.55, 0.63], far: 0.42, point: 154, lean: 12, roll: -4 }], [1.87, { at: [0.57, 0.63], far: 0.42, point: 146, lean: 16, roll: -6 }],
    [2.0, { at: [0.635, 0.7], far: 0.42, point: 152, lean: 16, roll: -8 }], [2.12, KNIFE_LET_DOWN], [2.3, KNIFE_REST],
  ],
  held: [[0, 0]],
  loose: [[0, 0], [0.8, 0], [0.9, 1], [1.72, 1], [1.82, 0]],
  hand: [[0, { dir: 150, lean: 26, roll: 60 }], [0.86, { dir: 158, lean: 24, roll: 66 }], [0.94, { dir: 142, lean: 26, roll: 62 }], [1.06, { dir: 148, lean: 24, roll: 60 }], [1.14, { dir: 150, lean: 22, roll: 58 }],
    [1.22, { dir: 128, lean: 16, roll: 48 }], [1.3, { dir: 120, lean: 14, roll: 44 }], [1.38, { dir: 140, lean: 20, roll: 56 }], [1.46, { dir: 148, lean: 26, roll: 66 }], [1.54, { dir: 172, lean: 22, roll: 88 }],
    [1.64, { dir: 164, lean: 18, roll: 112 }], [1.72, { dir: 160, lean: 18, roll: 108 }], [1.82, { dir: 166, lean: 22, roll: 90 }]],
  rests: [[0, 0]],
  along: [[0, 0], [0.8, 0.08], [0.9, 0.115], [1.24, 0.115], [1.36, 0.06], [1.46, 0.02], [1.56, 0.02], [1.7, 0.01], [1.8, 0]],
  right: [[0, FIST], [0.78, FIST], [0.9, PINCHED], [1.74, PINCHED], [1.84, FIST]],
  knife: [[0, 0, 0, 0], [0.8, 0, 0, 0], [0.88, 0.05, 0.12, 0], [0.94, 0.1, 0.5, 0], [1.0, 0.06, 0.4, 0], [1.07, 0.02, 0.12, 0], [1.13, 0.05, 0.06, 0], [1.18, 0.12, 0.2, 0], [1.23, 0.06, 0.34, 0], [1.28, 0.02, 0.46, 0], [1.33, 0.1, 0.34, 0],
    [1.38, 0.0, 0.28, 0], [1.43, 0.08, 0.14, 0], [1.49, 0.55, 0.72, 0], [1.54, 0.86, 0.96, 0], [1.6, 1, 1, 0], [1.66, 1, 1, 0], [1.71, 0.52, 0.78, 0], [1.76, 0.36, 0.55, 0], [1.8, 0.08, 0.3, 0], [1.85, 0, 0.03, 0], [1.88, 0, 0, 0]],
  fingers: [[0, WRAP], [0.76, WRAP], [0.86, LIFT], [0.96, LOOSE_PINCH], [1.08, [0, 0.5, 0.1, 0.1, 0.2]], [1.2, [0, 0.95, 0.15, 0.1, 0.2]], [1.3, [0.1, 1, 0.3, 0.25, 0.3]], [1.38, [0.1, 0.5, 0.3, 0.3, 0.4]], [1.48, LOOSE_PINCH],
    [1.56, LIFT], [1.64, [0.4, 0.85, 0.8, 0.8, 0.8]], [1.74, [0.2, 0.5, 0.7, 0.7, 0.8]], [1.84, LIFT], [1.94, WRAP]],
  brace: [[0, 0], [0.2, 0], [0.29, 1], [0.7, 1], [0.84, 0]],
  away: [[0, 0], [0.05, 0.4], [0.2, 0.3], [0.3, 0], [0.72, 0], [0.92, 1], [1.72, 1], [1.98, 0]],
  cues: [[0.92, "clack"], [1.02, "clack"], [1.2, "air"], [1.32, "clack"], [1.44, "air"], [1.55, "clack"], [1.6, "clack"], [1.72, "air"], [1.81, "clack"], [1.87, "latch"]],
});

/**
 * The inspect, five seconds, read off slow motion a twenty-fifth of a second at a time: two flips held upright with the
 * hand following the knife round, a pinch palm down and a flick open, a turn on the open fingers with
 * the palm coming round to the eye, over to the back of the hand and round again, a dip, a spin on the
 * pointing index, the knife turned about the thumb and index through a second dip, a last turn on the spread hand,
 * then shut and held in the fist before it is flicked open to rest.
 */
const FLOURISH = clip(5.3, PIN, {
  aside: [0.2, 4.95, 0.075],
  look: [
    [0, KNIFE_REST], [0.06, { at: [0.65, 0.72], far: 0.42, point: 148, lean: 24, roll: -6 }], [0.1, { at: [0.66, 0.62], far: 0.42, point: 133, lean: 14, roll: 0 }], [0.14, { at: [0.667, 0.61], far: 0.42, point: 129, lean: 8, roll: 2 }],
    [0.18, { at: [0.66, 0.65], far: 0.42, point: 134, lean: 8, roll: 2 }], [0.22, { at: [0.634, 0.735], far: 0.42, point: 120, lean: 10, roll: 0 }], [0.26, { at: [0.635, 0.64], far: 0.42, point: 126, lean: 8, roll: 0 }],
    [0.3, { at: [0.752, 0.44], far: 0.41, point: 91, lean: 2, roll: 4 }], [0.34, { at: [0.806, 0.446], far: 0.41, point: 78, lean: 0, roll: 6 }], [0.38, { at: [0.867, 0.437], far: 0.41, point: 64, lean: 0, roll: 8 }],
    [0.42, { at: [0.918, 0.5], far: 0.41, point: 44, lean: 0, roll: 8 }], [0.46, { at: [0.925, 0.54], far: 0.41, point: 40, lean: 0, roll: 8 }], [0.5, { at: [0.9, 0.5], far: 0.41, point: 51, lean: 0, roll: 8 }],
    [0.54, { at: [0.786, 0.437], far: 0.41, point: 85, lean: 2, roll: 6 }], [0.58, { at: [0.748, 0.4], far: 0.41, point: 90, lean: 2, roll: 4 }], [0.62, { at: [0.628, 0.47], far: 0.41, point: 116, lean: 4, roll: 2 }],
    [0.66, { at: [0.572, 0.56], far: 0.42, point: 126, lean: 6, roll: 0 }], [0.7, { at: [0.5, 0.72], far: 0.42, point: 140, lean: 8, roll: 0 }],
    // Palm down, held by the end of one handle, the rest hanging; then flicked open.
    [0.74, { at: [0.475, 0.92], far: 0.42, point: 184, lean: 8, roll: 0 }], [0.78, { at: [0.48, 0.87], far: 0.42, point: 180, lean: 8, roll: 0 }], [0.82, { at: [0.594, 0.65], far: 0.42, point: 152, lean: 10, roll: 0 }],
    [0.86, { at: [0.67, 0.615], far: 0.42, point: 146, lean: 14, roll: -2 }], [0.9, { at: [0.695, 0.615], far: 0.42, point: 134, lean: 18, roll: -4 }], [0.94, { at: [0.687, 0.645], far: 0.42, point: 139, lean: 18, roll: -4 }],
    [0.98, { at: [0.655, 0.65], far: 0.42, point: 146, lean: 16, roll: -2 }], [1.02, { at: [0.61, 0.67], far: 0.42, point: 152, lean: 12, roll: 0 }],
    // On the open fingers. From here `point` stays put and the knife's turn is in `knife`.
    [1.06, { at: [0.612, 0.655], far: 0.42, point: 150, lean: 8, roll: 0 }], [1.1, { at: [0.6, 0.7], far: 0.42, point: 150, lean: 6, roll: 0 }], [1.15, { at: [0.605, 0.72], far: 0.42, point: 150, lean: 6, roll: 0 }],
    [1.22, { at: [0.647, 0.63], far: 0.41, point: 150, lean: 4, roll: 0 }], [1.28, { at: [0.69, 0.6], far: 0.41, point: 150, lean: 2, roll: 2 }], [1.34, { at: [0.745, 0.6], far: 0.41, point: 150, lean: 0, roll: 4 }],
    [1.42, { at: [0.78, 0.55], far: 0.41, point: 150, lean: 0, roll: 4 }], [1.47, { at: [0.71, 0.58], far: 0.41, point: 150, lean: 2, roll: 2 }], [1.52, { at: [0.695, 0.6], far: 0.41, point: 150, lean: 4, roll: 0 }],
    [1.58, { at: [0.66, 0.62], far: 0.41, point: 150, lean: 6, roll: 0 }], [1.63, { at: [0.6, 0.7], far: 0.42, point: 150, lean: 8, roll: 0 }], [1.7, { at: [0.6, 0.62], far: 0.42, point: 150, lean: 8, roll: 0 }],
    [1.76, { at: [0.6, 0.6], far: 0.42, point: 150, lean: 6, roll: 0 }], [1.82, { at: [0.677, 0.613], far: 0.41, point: 150, lean: 2, roll: 0 }], [1.9, { at: [0.7, 0.675], far: 0.41, point: 150, lean: 0, roll: 2 }],
    [1.98, { at: [0.67, 0.63], far: 0.41, point: 150, lean: 2, roll: 0 }], [2.03, { at: [0.625, 0.635], far: 0.41, point: 150, lean: 4, roll: 0 }],
    // Down into the first dip, palm down again.
    [2.09, { at: [0.57, 0.8], far: 0.42, point: 164, lean: 8, roll: 0 }], [2.15, { at: [0.608, 0.86], far: 0.42, point: 178, lean: 10, roll: 0 }], [2.21, { at: [0.63, 0.75], far: 0.42, point: 176, lean: 10, roll: 0 }],
    [2.27, { at: [0.612, 0.75], far: 0.42, point: 164, lean: 8, roll: 0 }], [2.33, { at: [0.6, 0.752], far: 0.42, point: 150, lean: 8, roll: 0 }], [2.38, { at: [0.585, 0.7], far: 0.42, point: 150, lean: 8, roll: 0 }],
    // On the index finger.
    [2.42, { at: [0.608, 0.61], far: 0.41, point: 150, lean: 6, roll: 0 }], [2.46, { at: [0.622, 0.53], far: 0.41, point: 150, lean: 4, roll: 0 }], [2.51, { at: [0.65, 0.425], far: 0.41, point: 150, lean: 4, roll: 0 }],
    [2.56, { at: [0.64, 0.46], far: 0.41, point: 150, lean: 4, roll: 0 }], [2.62, { at: [0.66, 0.645], far: 0.41, point: 150, lean: 4, roll: 0 }],
    // About the thumb and index, through the second dip.
    [2.67, { at: [0.735, 0.75], far: 0.41, point: 150, lean: 2, roll: 0 }], [2.71, { at: [0.74, 0.7], far: 0.41, point: 150, lean: 2, roll: 0 }], [2.75, { at: [0.657, 0.53], far: 0.41, point: 150, lean: 2, roll: 0 }], [2.79, { at: [0.66, 0.44], far: 0.41, point: 150, lean: 2, roll: 0 }],
    [2.84, { at: [0.68, 0.58], far: 0.4, point: 150, lean: 2, roll: 0 }], [2.9, { at: [0.762, 0.71], far: 0.4, point: 150, lean: 0, roll: 0 }], [2.96, { at: [0.804, 0.62], far: 0.4, point: 150, lean: 0, roll: 0 }],
    [3.03, { at: [0.752, 0.57], far: 0.4, point: 150, lean: 0, roll: 0 }], [3.09, { at: [0.715, 0.6], far: 0.4, point: 150, lean: 2, roll: 0 }], [3.15, { at: [0.683, 0.72], far: 0.41, point: 150, lean: 4, roll: 0 }],
    [3.21, { at: [0.682, 0.89], far: 0.42, point: 150, lean: 8, roll: 0 }], [3.27, { at: [0.694, 0.965], far: 0.42, point: 150, lean: 8, roll: 0 }], [3.33, { at: [0.672, 0.79], far: 0.42, point: 150, lean: 6, roll: 0 }],
    [3.4, { at: [0.703, 0.648], far: 0.41, point: 150, lean: 4, roll: 0 }], [3.47, { at: [0.748, 0.6], far: 0.4, point: 150, lean: 0, roll: 0 }], [3.55, { at: [0.776, 0.666], far: 0.4, point: 150, lean: 0, roll: 0 }], [3.62, { at: [0.775, 0.71], far: 0.4, point: 150, lean: 0, roll: 0 }],
    // On the spread hand, raised toward the eye.
    [3.7, { at: [0.71, 0.6], far: 0.4, point: 150, lean: 0, roll: 0 }], [3.77, { at: [0.702, 0.54], far: 0.39, point: 150, lean: 0, roll: 0 }], [3.86, { at: [0.748, 0.455], far: 0.38, point: 150, lean: 0, roll: 0 }],
    [3.95, { at: [0.77, 0.385], far: 0.37, point: 150, lean: 0, roll: 0 }], [4.03, { at: [0.768, 0.37], far: 0.38, point: 146, lean: 0, roll: 0 }],
    // Shut in the fist and held, turned over, and flicked open.
    [4.1, { at: [0.8, 0.44], far: 0.4, point: 112, lean: 2, roll: 2 }], [4.16, { at: [0.785, 0.52], far: 0.41, point: 84, lean: 2, roll: 4 }], [4.23, { at: [0.81, 0.58], far: 0.41, point: 84, lean: 2, roll: 4 }], [4.36, { at: [0.795, 0.5], far: 0.41, point: 91, lean: 2, roll: 4 }],
    [4.6, { at: [0.792, 0.497], far: 0.41, point: 91, lean: 2, roll: 4 }], [4.7, { at: [0.755, 0.58], far: 0.41, point: 114, lean: 4, roll: 0 }], [4.79, { at: [0.735, 0.68], far: 0.42, point: 146, lean: 10, roll: -4 }],
    [4.88, { at: [0.715, 0.67], far: 0.42, point: 154, lean: 12, roll: -6 }], [4.96, { at: [0.665, 0.68], far: 0.42, point: 158, lean: 12, roll: -6 }], [5.04, { at: [0.64, 0.69], far: 0.42, point: 154, lean: 16, roll: -8 }],
    [5.13, KNIFE_LET_DOWN], [5.3, KNIFE_REST],
  ],
  // Changed over whenever both handles are together in the hand.
  held: [[0, 0], [0.235, 1], [1.0, 1]],
  knife: [[0, 0, 0, 0], [0.06, 0, 0.02, 0], [0.1, 0.06, 0.14, 0], [0.14, 0.36, 0.36, 0], [0.18, 0.69, 0.78, 0], [0.225, 1, 1, 0], [0.24, 1, 1, 0], [0.26, 0.76, 0.96, 0], [0.3, 0.51, 0.9, 0], [0.34, 0.43, 0.74, 0], [0.38, 0.33, 0.56, 0],
    [0.42, 0.23, 0.36, 0], [0.46, 0.08, 0.28, 0], [0.5, 0.07, 0.13, 0], [0.54, 0.1, 0.26, 0], [0.58, 0.36, 0.43, 0], [0.62, 0.98, 0.54, 0], [0.66, 1, 1, 0], [0.7, 1, 1, 0], [0.74, 0.5, 0.96, 0], [0.78, 0.45, 0.92, 0],
    [0.82, 0.25, 0.74, 0], [0.86, 0.08, 0.56, 0], [0.9, 0, 0.06, 0], [0.94, 0, 0.03, 0], [0.98, 0, 0.28, 0], [1.02, 0.07, 0.84, 0], [1.06, 0.25, 0.92, 0], [1.1, 0.7, 0.9, 10], [1.15, 0.5, 0.96, 40], [1.19, 0.12, 0.9, 20],
    [1.24, 0.28, 0.5, 60], [1.28, 1 / 3, 1 / 3, 110], [1.36, 1 / 3, 1 / 3, 230], [1.44, 0.4, 0.42, 360], [1.52, 0.34, 0.36, 520], [1.58, 0.7, 0.75, 740], [1.63, 1, 1, 890], [1.68, 0.96, 0.96, 910], [1.76, 0.5, 0.55, 950],
    [1.82, 1 / 3, 1 / 3, 1020], [1.98, 1 / 3, 1 / 3, 1310], [2.04, 0.4, 0.4, 1425], [2.09, 0.5, 0.8, 1440], [2.15, 0.52, 0.95, 1440], [2.21, 0.6, 0.98, 1440], [2.27, 0.9, 0.97, 1440], [2.33, 0.5, 0.55, 1460], [2.4, 1 / 3, 1 / 3, 1530],
    [2.62, 1 / 3, 1 / 3, 1920], [2.7, 0.6, 0.5, 2060], [2.75, 0.85, 0.9, 2150], [2.79, 0.7, 0.9, 2160], [2.84, 0.4, 0.4, 2210], [2.9, 1 / 3, 1 / 3, 2310], [3.09, 1 / 3, 1 / 3, 2600], [3.15, 0.5, 0.6, 2690], [3.21, 0.9, 0.94, 2740],
    [3.28, 1, 1, 2760], [3.33, 0.8, 0.86, 2790], [3.4, 0.42, 0.45, 2870], [3.47, 1 / 3, 1 / 3, 2980], [3.7, 1 / 3, 1 / 3, 3350], [3.93, 1 / 3, 1 / 3, 3580], [4.03, 0.45, 0.5, 3600], [4.1, 0.95, 0.96, 3600], [4.14, 1, 1, 3600],
    [4.98, 1, 1, 3600], [5.07, 0.1, 0.4, 3600], [5.12, 0, 0, 3600]],
  loose: [[0, 0], [1.0, 0], [1.1, 1], [1.56, 1], [1.62, 0.7], [1.7, 1], [2.02, 1], [2.1, 0], [2.25, 0], [2.33, 1], [4.02, 1], [4.12, 0], [4.88, 0], [4.96, 0.75], [5.06, 0]],
  hand: [[0, { dir: 165, lean: 20, roll: 100 }], [1.07, { dir: 166, lean: 20, roll: 100 }], [1.13, { dir: 146, lean: 20, roll: 112 }], [1.2, { dir: 126, lean: 16, roll: 84 }], [1.25, { dir: 124, lean: 14, roll: 44 }], [1.3, { dir: 136, lean: 14, roll: 10 }],
    [1.36, { dir: 134, lean: 12, roll: -2 }], [1.43, { dir: 130, lean: 14, roll: 2 }], [1.5, { dir: 138, lean: 18, roll: 26 }], [1.57, { dir: 136, lean: 28, roll: 64 }], [1.63, { dir: 164, lean: 22, roll: 106 }],
    [1.7, { dir: 162, lean: 14, roll: 142 }], [1.76, { dir: 158, lean: 14, roll: 140 }], [1.82, { dir: 138, lean: 16, roll: 70 }], [1.88, { dir: 134, lean: 14, roll: 14 }], [1.96, { dir: 134, lean: 14, roll: 8 }], [2.03, { dir: 154, lean: 22, roll: 56 }],
    [2.1, { dir: 172, lean: 24, roll: 82 }], [2.26, { dir: 168, lean: 20, roll: 106 }], [2.32, { dir: 154, lean: 14, roll: 142 }], [2.38, { dir: 158, lean: 12, roll: 124 }], [2.43, { dir: 170, lean: 10, roll: 78 }], [2.51, { dir: 152, lean: 10, roll: 66 }],
    [2.57, { dir: 158, lean: 12, roll: 68 }], [2.63, { dir: 188, lean: 18, roll: 78 }], [2.69, { dir: 198, lean: 20, roll: 80 }], [2.75, { dir: 172, lean: 24, roll: 70 }], [2.8, { dir: 160, lean: 26, roll: 62 }], [2.86, { dir: 166, lean: 28, roll: 70 }],
    [2.96, { dir: 176, lean: 28, roll: 78 }], [3.08, { dir: 176, lean: 28, roll: 80 }], [3.16, { dir: 188, lean: 24, roll: 84 }], [3.22, { dir: 206, lean: 20, roll: 88 }], [3.28, { dir: 214, lean: 18, roll: 90 }], [3.35, { dir: 196, lean: 22, roll: 84 }], [3.47, { dir: 172, lean: 28, roll: 72 }],
    [3.62, { dir: 168, lean: 28, roll: 74 }], [3.72, { dir: 150, lean: 18, roll: 72 }], [3.8, { dir: 142, lean: 14, roll: 66 }], [3.92, { dir: 128, lean: 12, roll: 52 }], [4.02, { dir: 124, lean: 18, roll: 56 }], [4.12, { dir: 128, lean: 34, roll: 60 }],
    [4.94, { dir: 160, lean: 18, roll: 68 }], [5.05, { dir: 168, lean: 20, roll: 88 }]],
  rests: [[0, 0], [1.1, 0.2], [1.2, 0.6], [1.28, 1], [1.48, 1], [1.57, 0], [1.63, 0], [1.7, 1], [1.96, 1], [2.04, 0], [2.26, 0], [2.33, 1], [2.38, 1], [2.43, 2], [2.56, 2], [2.63, 0.4], [2.68, 0], [3.64, 0], [3.74, 1], [3.98, 1], [4.08, 0]],
  right: [[0, FIST], [0.62, FIST], [0.7, PINCHED], [4.03, PINCHED], [4.12, FIST], [4.86, FIST], [4.95, PINCHED], [5.05, PINCHED], [5.13, FIST]],
  fingers: [[0, WRAP], [0.06, WRAP], [0.11, LIFT], [0.18, LIFT], [0.23, WRAP], [0.29, LIFT], [0.38, WRAP], [0.48, WRAP], [0.54, LIFT], [0.62, LIFT], [0.7, LOOSE_PINCH], [0.88, LOOSE_PINCH], [0.96, WRAP], [1.04, LIFT],
    [1.12, FLAT], [1.2, [0.3, 1, 0.8, 0.9, 1]], [1.28, FLAT], [1.36, RIPPLE], [1.44, FLAT], [1.52, RIPPLE], [1.58, LOOSE_PINCH], [1.63, LOOSE_PINCH], [1.7, FLAT], [1.78, FLAT], [1.86, RIPPLE], [1.96, FLAT], [2.04, LIFT], [2.1, LOOSE_PINCH], [2.25, LOOSE_PINCH],
    [2.32, FLAT], [2.38, FLAT], [2.43, POINTING], [2.57, POINTING], [2.63, LOOSE_PINCH], [2.8, [0.1, 0.12, 0.1, 0.1, 0.15]], [2.95, LOOSE_PINCH], [3.64, LOOSE_PINCH], [3.74, FLAT], [3.84, RIPPLE], [3.96, FLAT], [4.04, RIPPLE], [4.1, LIFT], [4.18, WRAP],
    [4.84, WRAP], [4.93, [0.4, 0.8, 0.6, 0.6, 0.6]], [5.04, FLAT], [5.1, LIFT], [5.18, WRAP]],
  away: [[0, 0], [0.22, 1], [4.86, 1], [5.12, 0]],
  cues: [[0.12, "clack"], [0.21, "clack"], [0.28, "clack"], [0.4, "clack"], [0.52, "clack"], [0.6, "clack"], [0.65, "clack"], [0.75, "clack"], [0.88, "latch"], [1.04, "clack"], [1.3, "air"], [1.46, "air"], [1.62, "clack"], [1.86, "air"],
    [2.12, "clack"], [2.26, "clack"], [2.44, "air"], [2.56, "air"], [2.74, "clack"], [2.92, "air"], [3.06, "air"], [3.24, "clack"], [3.5, "air"], [3.66, "air"], [3.84, "air"], [4.09, "clack"], [4.13, "latch"], [5.06, "clack"], [5.11, "latch"]],
});

export const KNIFE: Moves = {
  reload: {}, rest: BELT, look: { keys: path([[0, KNIFE_REST]]), anchor: PIN },
  swings: { clips: [KNIFE_THRUST.clip, KNIFE_SWEEP.clip, KNIFE_BACKHAND.clip], seconds: 0.38, each: [KNIFE_THRUST.seconds, KNIFE_SWEEP.seconds, KNIFE_BACKHAND.seconds] },
  heavy: KNIFE_HEAVY.clip, heavySeconds: KNIFE_HEAVY.seconds, draw: KNIFE_DRAW.clip, drawSeconds: KNIFE_DRAW.seconds, inspect: [FLOURISH],
};
