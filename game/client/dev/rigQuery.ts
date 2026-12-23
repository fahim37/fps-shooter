import type { WeaponId } from "../../shared/weapons";
import type { OpticId } from "../../shared/optics";

/** What the rig viewer shows, from its URL (app/dev/rig/page.tsx) or live from `__rig.show` (scripts/dev/fpp-sheet.ts). */
export interface RigQuery {
  fpp: boolean; raise?: "up" | "down"; orbit: boolean; solo: boolean; move: number; weapon: WeaponId; optic?: OpticId;
  pitch: number; speed: number; reload: number; ads: number; swing: number; inspect: number; trick: number; heavy: boolean;
  shot: number; draw: number; fire: number; sprint: number; fov: number; cam: [number, number, number]; target?: [number, number, number];
  /** Trying out a hold or elbows (VIEW_HOLD, VIEW_ELBOWS in CharacterRig) without editing code. */
  /** Third person, live only: seconds the pose has been playing, and the rest of a body's state. */
  time: number; crouch: boolean; air: boolean; slide: number; lean: number;
  /**
   * A body played through changes: `play=0.5,speed,5.7;1.5,speed,0;1.5,turn,1.6` sets each value from its
   * second on. Speed and direction ease in as a player's do; `turn` is the aim turned that far (rad), and
   * `jump` leaves the ground. The camera goes along.
   */
  play: { at: number; key: string; to: number }[];
  /** First person, live only: played from rest for `time` seconds, a shot going off `shot` seconds in, the view turning `turn` rad/s for the first quarter second. */
  film: boolean; turn: number;
  /** First person, live only: a grenade out, its pin pulled `nade` seconds ago, and/or `thrown` 0..1 of the way through a throw (`lob` underhand). */
  nade: number; thrown: number; lob: boolean;
  /** Close-up of a hand from a side: "r-left", "l-front"... (LOOKS in RigViewer). Live poses only. */
  look?: string;
  hold?: number[]; er?: number[]; el?: number[];
}

export function rigQuery(get: (key: string) => string | undefined): RigQuery {
  const num = (key: string, d: number) => { const v = Number(get(key) ?? d); return Number.isFinite(v) ? v : d; };
  const vec = (v: string) => v.split(",").map(Number) as [number, number, number];
  const raise = get("raise"), target = get("target");
  return {
    fpp: get("fpp") === "1", orbit: get("orbit") === "1" || !!get("look"), solo: get("solo") === "1", heavy: get("heavy") === "1",
    raise: raise === "up" || raise === "down" ? raise : undefined,
    weapon: (get("weapon") ?? "ar") as WeaponId, optic: get("optic") as OpticId | undefined,
    move: num("move", 0), pitch: num("pitch", 0), speed: num("speed", 0), reload: num("reload", -1), ads: num("ads", 0), sprint: num("sprint", 0),
    swing: Math.max(0, Math.floor(num("swing", 0))), inspect: num("inspect", -1), trick: Math.max(0, Math.floor(num("trick", 0))),
    shot: num("shot", -1), draw: num("draw", -1), fire: num("fire", 0), fov: num("fov", 78),
    cam: vec(get("cam") ?? "3.2,1.7,-3.6"), target: target ? vec(target) : undefined,
    time: num("time", 1), crouch: get("crouch") === "1", air: get("air") === "1", slide: num("slide", 0), lean: num("lean", 0),
    play: (get("play") ?? "").split(";").filter(Boolean).map((step) => { const [at, key, to] = step.split(","); return { at: Number(at), key, to: Number(to ?? 1) }; }),
    film: get("film") === "1", turn: num("turn", 0), nade: num("nade", -1), thrown: num("thrown", -1), lob: get("lob") === "1",
    look: get("look"),
    hold: get("hold")?.split(",").map(Number), er: get("er")?.split(",").map(Number), el: get("el")?.split(",").map(Number),
  };
}
