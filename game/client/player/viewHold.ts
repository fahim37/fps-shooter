import type { WeaponId } from "../../shared/weapons";

type Six = [number, number, number, number, number, number];
type Three = [number, number, number];

/**
 * First person draws the arms and weapon as if through a lens this wide (degrees, vertical), whatever
 * the player's field of view. The world's wide angle would stretch hands near the edge of the
 * screen and shrink the gun; aimed, it gives way to the camera's own so sights line up as ever.
 */
export const VIEWMODEL_FOV = 58;

/**
 * Where each weapon is held at the hip, in view space: [x, y, z, pitch, yaw, roll] as in
 * handling.ts. Set so both hands show and the barrel leads the eye to the crosshair. Blades only
 * keep an origin here: their clips say the rest (blades.ts).
 */
export const VIEW_HOLD: Record<WeaponId, Six> = {
  ar: [0.13, -0.17, -0.3, 0.07, 0.1, 0],
  smg: [0.12, -0.16, -0.29, 0.07, 0.1, 0],
  shotgun: [0.12, -0.16, -0.34, 0.06, 0.09, 0],
  sniper: [0.125, -0.165, -0.32, 0.06, 0.09, 0],
  pistol: [0.125, -0.128, -0.42, 0.05, 0.08, 0.03],
  knife: [0.13, -0.21, -0.4, 0, 0, 0],
  katana: [0.15, -0.25, -0.3, 0, 0, 0],
};

/**
 * How each is carried at a run, in the same terms: long guns across the chest with the muzzle up to the
 * left, clear of the middle of the view; the revolver tucked in and pointed down and away. Blades keep their hold.
 */
export const VIEW_RUN: Record<WeaponId, Six> = {
  ar: [0.155, -0.2, -0.36, 0.33, 0.9, 0.16],
  smg: [0.145, -0.195, -0.36, 0.33, 0.9, 0.16],
  shotgun: [0.15, -0.205, -0.39, 0.38, 0.86, 0.16],
  sniper: [0.14, -0.215, -0.38, 0.42, 0.84, 0.2],
  pistol: [0.11, -0.142, -0.42, -0.36, 0.66, 0.24],
  knife: [0.125, -0.212, -0.4, -0.1, 0.12, 0.05],
  katana: [0.145, -0.256, -0.3, -0.08, 0.1, 0.06],
};

/**
 * Where each forearm comes from, in view space (m): a point below and beside the screen that the
 * elbow lies toward. The shoulders are never seen, so the arm is built back from the hand.
 */
export const VIEW_ELBOWS: Record<"gun" | "pistol" | "knife" | "katana" | "grenade", { r: Three; l: Three }> = {
  gun: { r: [0.3, -0.5, 0.16], l: [-0.24, -0.56, -0.02] },
  pistol: { r: [0.3, -0.52, 0.1], l: [-0.32, -0.6, 0.1] },
  knife: { r: [0.42, -0.42, 0.02], l: [-0.44, -0.42, 0.02] },
  katana: { r: [0.42, -0.5, 0.05], l: [-0.3, -0.42, -0.05] },
  grenade: { r: [0.36, -0.46, 0.08], l: [-0.56, -0.36, -0.1] },
};
