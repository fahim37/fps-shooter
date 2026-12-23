/** Every moment of every move worth checking in first person, by weapon, as rig viewer queries (app/dev/rig/page.tsx). */
const sweep = (param: string, to: number, step: number, extra = "") => Array.from({ length: Math.floor(to / step) + 1 }, (_, i) => `${param}=${(i * step).toFixed(3)}${extra}`);
export const POSES: Record<string, string[]> = {
  knife: [...sweep("draw", 1.25, 0.025), ...sweep("inspect", 5.3, 0.03), ...sweep("shot", 2.35, 0.03, "&heavy=1"), ...[0, 1, 2].flatMap((n) => sweep("shot", 2.1, 0.03, `&swing=${n}`))],
  katana: [...sweep("draw", 1.02, 0.025), ...sweep("inspect", 7.3, 0.03), ...sweep("shot", 2.2, 0.025, "&heavy=1"), ...[0, 1, 2, 3].flatMap((n) => sweep("shot", 2.2, 0.025, `&swing=${n}`))],
};
for (const gun of ["ar", "smg", "shotgun", "sniper", "pistol"]) {
  POSES[gun] = [...sweep("reload", 1, 0.02), ...sweep("ads", 1, 0.1), ...sweep("draw", 0.6, 0.05), ...sweep("shot", 0.7, 0.03),
    ...sweep("time", 1, 0.08, "&film=1&speed=8&sprint=1"), ...sweep("time", 0.6, 0.06, "&film=1&turn=8")];
}
// A grenade: its pin pulled, held ready, thrown both ways.
POSES.grenade = [...sweep("nade", 0.9, 0.025), ...sweep("thrown", 0.7, 0.02), ...sweep("thrown", 0.7, 0.02, "&lob=1")].map((pose) => `${pose}&weapon=ar`);
