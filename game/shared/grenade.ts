import { GRAVITY, SPRINT_SPEED, TICK_RATE } from "./constants";
import { GRENADE } from "./weapons";
import { QUERY_WORLD, type World } from "./physics";

type Vec3 = [number, number, number];

/** Radius (m) of the ball a grenade flies, bounces and rolls as. */
export const GRENADE_RADIUS = 0.07;
/** Share of the thrower's speed along the aim added to a full throw, and what being off the ground adds (m/s). */
const RUN_CARRY = 0.4;
const AIR_BONUS = 2;
/** Share of the thrower's motion a dropped grenade keeps. */
const DROP_CARRY = 0.9;
/** Steps of a grenade's flight per second: one per server tick. */
export const GRENADE_STEP_HZ = TICK_RATE;

/**
 * Launch velocity of a grenade thrown along `dir` at `power` (lob..1) by a player moving at `vel`.
 * The grenade always goes where the mouse points: movement only changes how hard it's thrown.
 * Running toward the aim and being off the ground each add a little range; strafing or backing
 * away adds nothing and never bends the path. Speeds are capped, since clients report their own.
 * Power 0 drops it, with the thrower's motion: a grenade cooked too long goes off in the hand.
 */
export function grenadeVelocity(dir: Vec3, power: number, vel: Vec3, airborne = false): Vec3 {
  if (power <= 0) {
    const keep = DROP_CARRY * Math.min(1, SPRINT_SPEED / (Math.hypot(vel[0], vel[2]) || 1));
    return [vel[0] * keep, 0, vel[2] * keep];
  }
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const flat = Math.hypot(dir[0], dir[2]) || 1;
  const strength = Math.min(1, Math.max(GRENADE.lobPower, power));
  const forward = Math.min(SPRINT_SPEED, Math.max(0, (vel[0] * dir[0] + vel[2] * dir[2]) / flat));
  const speed = (GRENADE.throwSpeed + forward * RUN_CARRY + (airborne ? AIR_BONUS : 0)) * strength;
  return [dir[0] / len * speed, dir[1] / len * speed + 3, dir[2] / len * speed];
}

/** How far from the blast at `at` the nearest of `points` it can reach is, or null if it reaches none. */
export function blastDistance(at: Vec3, points: Vec3[], reaches: (point: Vec3) => boolean): number | null {
  let nearest: number | null = null;
  for (const p of points) {
    const d = Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]);
    if (d <= GRENADE.radius && (nearest === null || d < nearest) && reaches(p)) nearest = d;
  }
  return nearest;
}

/** The map's surface nearest to a point: how far off it is, and which way from it the point lies. */
export type NearestSurface = (p: Vec3) => { distance: number; normal: Vec3 };

export function nearestSurface(world: World): NearestSurface {
  return ([x, y, z]) => {
    const hit = world.projectPoint({ x, y, z }, true, undefined, QUERY_WORLD);
    if (!hit) return { distance: Infinity, normal: [0, 1, 0] };
    const nx = x - hit.point.x, ny = y - hit.point.y, nz = z - hit.point.z, distance = Math.hypot(nx, ny, nz);
    return distance > 1e-6 ? { distance, normal: [nx / distance, ny / distance, nz / distance] } : { distance: 0, normal: [0, 1, 0] };
  };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** Share of the speed into a surface that comes back out of it: a frag is heavy and barely bounces. */
const BOUNCE = 0.28;
/** Impacts slower than this (m/s, into the surface) settle instead of bouncing. */
const BOUNCE_MIN_SPEED = 1.3;
/**
 * What an impact takes of the speed along the surface: up to this share of it, as the grip turns
 * sliding into tumbling, but no more than `GRIP` times the blow. A glancing hit keeps nearly all.
 */
const SCRUB = 0.6;
const GRIP = 0.9;
/** On the ground it slows at this rate (1/s), and by this much (m/s²) whatever its speed, so it lies still on a gentle slope. */
const ROLL_DAMPING = 3;
const ROLL_RESIST = 4;
/** Flatter than this (up part of the normal) is ground to roll on; anything steeper it slides off. */
const GROUND = 0.7;
/** With something this close it moves no further at a time (m): less than its radius, so it cannot pass through. */
const HOP = 0.06;

/**
 * A live grenade: a ball under gravity that bounces a little and rolls to a stop. The server flies
 * the real one and the client draws the aiming arc with the same `stepGrenade`, so it goes where the
 * arc says.
 */
export interface GrenadeBall {
  p: Vec3; v: Vec3;
  /** On the ground and no longer bouncing. */
  rolling: boolean;
  /** The surface it last struck. */
  normal: Vec3 | null;
}

export const throwBall = (origin: Vec3, vel: Vec3): GrenadeBall => ({ p: origin, v: vel, rolling: false, normal: null });
export const isStill = (g: GrenadeBall) => g.rolling && length(g.v) === 0;

/** Moves a grenade on by one step. Returns how hard (m/s) it struck something, 0 if it didn't. */
export function stepGrenade(g: GrenadeBall, nearest: NearestSurface): number {
  // The map never moves: once still, it stays.
  if (isStill(g)) return 0;
  let left = 1 / GRENADE_STEP_HZ, struck = 0;
  g.v = scale(g.v, 1 - GRENADE.linearDamping * left);
  g.rolling = false;
  let clear = nearest(g.p).distance - GRENADE_RADIUS;
  while (left > 1e-6) {
    // As far as nothing can be in the way, or to the end of the step.
    const far = length(add(scale(g.v, left), [0, -GRAVITY, 0], left * left / 2));
    const t = far > Math.max(clear, HOP) ? left * Math.max(clear, HOP) / far : left;
    g.p = [g.p[0] + g.v[0] * t, g.p[1] + (g.v[1] - GRAVITY * t / 2) * t, g.p[2] + g.v[2] * t];
    g.v = [g.v[0], g.v[1] - GRAVITY * t, g.v[2]];
    left -= t;
    const { distance, normal: n } = nearest(g.p);
    clear = distance - GRENADE_RADIUS;
    if (clear >= 0) continue;
    g.p = add(g.p, n, -clear);
    clear = 0;
    g.normal = n;
    const vn = dot(g.v, n);
    if (vn >= 0) continue;
    const along = add(g.v, n, -vn), slide = length(along), bounces = -vn > BOUNCE_MIN_SPEED;
    let kept = slide;
    if (bounces) {
      kept -= Math.min(SCRUB * slide, GRIP * (1 + BOUNCE) * -vn);
      struck = Math.max(struck, -vn);
    } else if (n[1] > GROUND) {
      g.rolling = true;
      kept = Math.max(0, kept - (kept * ROLL_DAMPING + ROLL_RESIST) * t);
    }
    g.v = add(slide > 1e-6 ? scale(along, kept / slide) : [0, 0, 0], n, bounces ? -vn * BOUNCE : 0);
  }
  return struck;
}

export interface GrenadeFlight {
  /** Ball centers, one per step, from the hand until it blows up or lies still. */
  points: Vec3[];
  /** Index into `points` of the first impact, or -1 if there is none; and that surface. */
  impact: number;
  impactNormal: Vec3 | null;
  /** Off the ground at the last point. */
  airborne: boolean;
}

/** A grenade's flight, `seconds` of it, from the hand: for the aiming arc, and for your own throw until the server has it. */
export function grenadeFlight(origin: Vec3, vel: Vec3, seconds: number, nearest: NearestSurface): GrenadeFlight {
  const ball = throwBall(origin, vel), points: Vec3[] = [origin];
  let impact = -1, impactNormal: Vec3 | null = null;
  for (let i = Math.max(1, Math.round(seconds * GRENADE_STEP_HZ)); i > 0 && !isStill(ball); i--) {
    stepGrenade(ball, nearest);
    points.push(ball.p);
    if (impact < 0 && ball.normal) { impact = points.length - 1; impactNormal = ball.normal; }
  }
  return { points, impact, impactNormal, airborne: !ball.rolling };
}
