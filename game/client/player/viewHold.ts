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
 * handling.ts. Set out to the lower right, clear of the middle of the view, the barrel leading the eye toward the crosshair. Blades only
 * keep an origin here: their clips say the rest (blades.ts).
 */
export const VIEW_HOLD: Record<WeaponId, Six> = {
  ar: [0.185, -0.2, -0.33, 0.06, 0.085, 0],
  smg: [0.175, -0.19, -0.32, 0.06, 0.085, 0],
  shotgun: [0.172, -0.187, -0.36, 0.055, 0.08, 0],
  sniper: [0.18, -0.195, -0.34, 0.055, 0.08, 0],
  pistol: [0.16, -0.142, -0.43, 0.045, 0.07, 0.03],
  knife: [0.13, -0.21, -0.4, 0, 0, 0],
  katana: [0.15, -0.25, -0.3, 0, 0, 0],
};

/**
 * How each is carried at a run, in the same terms: low in the right-hand corner with the muzzle down,
 * so a run leaves the view ahead open. Blades keep their hold.
 */
export const VIEW_RUN: Record<WeaponId, Six> = {
  ar: [0.2, -0.255, -0.33, -0.22, 0.34, -0.02],
  smg: [0.19, -0.245, -0.32, -0.22, 0.34, -0.02],
  shotgun: [0.19, -0.235, -0.36, -0.2, 0.32, -0.02],
  sniper: [0.195, -0.255, -0.34, -0.2, 0.32, -0.02],
  pistol: [0.17, -0.185, -0.42, -0.36, 0.4, 0.12],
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
