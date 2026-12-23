import { describe, expect, it } from "vitest";
import { GRENADE } from "./weapons";
import { SPRINT_SPEED } from "./constants";
import { GRENADE_RADIUS, GRENADE_STEP_HZ, blastDistance, grenadeFlight, grenadeVelocity, isStill, stepGrenade, throwBall } from "./grenade";

type V3 = [number, number, number];
/** Flat ground at y = 0. */
const ground = (p: V3) => ({ distance: Math.abs(p[1]), normal: [0, Math.sign(p[1]) || 1, 0] as V3 });
/** Ground rising toward -X at `angle` (rad). */
const slope = (angle: number) => (p: V3) => {
  const normal: V3 = [Math.sin(angle), Math.cos(angle), 0], d = p[0] * normal[0] + p[1] * normal[1];
  return { distance: Math.abs(d), normal };
};
const end = (flight: { points: V3[] }) => flight.points[flight.points.length - 1];

describe("grenade throws", () => {
  it("leaves the hand at full or lob speed", () => {
    expect(grenadeVelocity([1, 0, 0], 1, [0, 0, 0])).toEqual([GRENADE.throwSpeed, 3, 0]);
    // Strength is clamped between a lob and a full throw.
    expect(grenadeVelocity([0, 0, -1], 5, [0, 0, 0])[2]).toBeCloseTo(-GRENADE.throwSpeed);
    expect(grenadeVelocity([0, 0, -1], 0.1, [0, 0, 0])[2]).toBeCloseTo(-GRENADE.throwSpeed * GRENADE.lobPower);
  });

  it("goes where the mouse points, whichever way the thrower moves", () => {
    const heading = (v: V3) => Math.atan2(v[2], v[0]);
    const dir: V3 = [0.6, 0.2, -0.77];
    const still = grenadeVelocity(dir, 1, [0, 0, 0]);
    for (const vel of [[8, 0, 0], [-8, 0, 0], [0, 0, 8], [5.6, 6.4, 5.6], [-5.6, -3, -5.6]] as V3[]) {
      for (const airborne of [false, true]) expect(heading(grenadeVelocity(dir, 1, vel, airborne))).toBeCloseTo(heading(still), 10);
    }
    // Pure strafing and backing away add nothing.
    expect(grenadeVelocity([0, 0, -1], 1, [SPRINT_SPEED, 0, 0])).toEqual(grenadeVelocity([0, 0, -1], 1, [0, 0, 0]));
    expect(grenadeVelocity([0, 0, -1], 1, [0, 0, SPRINT_SPEED])).toEqual(grenadeVelocity([0, 0, -1], 1, [0, 0, 0]));
  });

  it("carries a little farther sprinting and jumping, and no farther than that", () => {
    const aim: V3 = [0.8, 0.6, 0];
    const range = (vel: V3, airborne = false) => {
      const flight = grenadeFlight([0, 1.5, 0], grenadeVelocity(aim, 1, vel, airborne), 4, ground);
      return flight.points[flight.impact][0];
    };
    const still = range([0, 0, 0]), sprint = range([SPRINT_SPEED, 0, 0]), jump = range([0, 0, 0], true), both = range([SPRINT_SPEED, 0, 0], true);
    expect(sprint / still).toBeGreaterThan(1.1);
    expect(jump / still).toBeGreaterThan(1.05);
    expect(both).toBeGreaterThan(sprint);
    expect(both / still).toBeLessThan(1.45);
    // Clients report their own speed: a faked one gains nothing past a sprint.
    expect(grenadeVelocity(aim, 1, [500, 0, 0])).toEqual(grenadeVelocity(aim, 1, [SPRINT_SPEED, 0, 0]));
  });

  it("drops a grenade that cooked off in the hand, carrying only the thrower's motion", () => {
    expect(grenadeVelocity([0, 0, -1], 0, [2, 0, 4])).toEqual([1.8, 0, 3.6]);
    expect(Math.hypot(...grenadeVelocity([0, 0, -1], 0, [500, 0, 0]))).toBeCloseTo(SPRINT_SPEED * 0.9);
  });

  it("reaches the nearest body part that isn't behind cover", () => {
    const head: V3 = [3, 1.6, 0], chest: V3 = [3, 1.1, 0], feet: V3 = [3, 0.3, 0];
    // Behind a low wall: only the head shows.
    expect(blastDistance([0, 0, 0], [head, chest, feet], (p) => p === head)).toBeCloseTo(Math.hypot(3, 1.6));
    expect(blastDistance([0, 0, 0], [head, chest, feet], () => true)).toBeCloseTo(Math.hypot(3, 0.3));
    expect(blastDistance([0, 0, 0], [head, chest, feet], () => false)).toBeNull();
    expect(blastDistance([GRENADE.radius + 3, 0, 0], [[0, 1, 0]], () => true)).toBeNull();
  });

  it("says how hard it strikes, and nothing of flying, rolling or lying still", () => {
    const ball = throwBall([0, 4, 0], [3, 0, 0]);
    const blows = Array.from({ length: 5 * GRENADE_STEP_HZ }, () => stepGrenade(ball, ground)).filter((speed) => speed > 0);
    // It drops 3.93 m at 20 m/s2, then bounces lower each time.
    expect(blows[0]).toBeCloseTo(Math.sqrt(2 * 20 * 3.93), 0);
    expect(blows.length).toBeLessThan(5);
    for (let i = 1; i < blows.length; i++) expect(blows[i]).toBeLessThan(blows[i - 1] * 0.4);
    expect(isStill(ball)).toBe(true);
    expect(ball.p[1]).toBeCloseTo(GRENADE_RADIUS, 6);
  });

  it("lies still on a gentle slope and rolls down a steep one", () => {
    const rest = (angle: number) => {
      const start: V3 = [Math.sin(angle) * 0.4, Math.cos(angle) * 0.4, 0];
      return end(grenadeFlight(start, [0, 0, 0], GRENADE.fuseMs / 1000, slope(angle)))[0] - start[0];
    };
    expect(Math.abs(rest(0.15))).toBeLessThan(0.3);
    expect(rest(0.5)).toBeGreaterThan(3);
  });

  it("goes through nothing, however fast it is thrown at a corner", () => {
    // A floor, and a wall across the way at x = 6, thin as paper.
    const room = (p: V3) => {
      const wall = Math.abs(6 - p[0]), floor = Math.abs(p[1]);
      return wall < floor ? { distance: wall, normal: [Math.sign(p[0] - 6), 0, 0] as V3 } : { distance: floor, normal: [0, Math.sign(p[1]) || 1, 0] as V3 };
    };
    for (const up of [-0.6, -0.2, 0, 0.3]) for (const speed of [8, 28, 60]) {
      const flight = grenadeFlight([0, 1.5, 0], [speed * Math.cos(up), speed * Math.sin(up), 0], GRENADE.fuseMs / 1000, room);
      expect(Math.max(...flight.points.map((p) => p[0]))).toBeLessThanOrEqual(6 - GRENADE_RADIUS + 1e-6);
      expect(Math.min(...flight.points.map((p) => p[1]))).toBeGreaterThanOrEqual(GRENADE_RADIUS - 1e-6);
      expect(flight.airborne).toBe(false);
    }
  });

  it("flies, lands, then rolls to a stop before the fuse runs out", () => {
    const vel = grenadeVelocity([0.8, 0.6, 0], 1, [0, 0, 0]);
    const flight = grenadeFlight([0, 1.5, 0], vel, GRENADE.fuseMs / 1000, ground);
    expect(flight.impact).toBeGreaterThan(0);
    const landing = flight.points[flight.impact];
    expect(landing[0]).toBeGreaterThan(15);
    // It rolls on past the landing spot, slowing, and rests on the ground at the end.
    expect(end(flight)[0]).toBeGreaterThan(landing[0] + 1);
    expect(end(flight)[0]).toBeLessThan(landing[0] + 7);
    expect(end(flight)[1]).toBeCloseTo(GRENADE_RADIUS, 6);
    expect(flight.airborne).toBe(false);
    expect(flight.points.length).toBeLessThan(GRENADE.fuseMs / 1000 * GRENADE_STEP_HZ);
    // A lob lands much shorter.
    const lob = grenadeFlight([0, 1.5, 0], grenadeVelocity([0.8, 0.6, 0], GRENADE.lobPower, [0, 0, 0]), GRENADE.fuseMs / 1000, ground);
    expect(end(lob)[0]).toBeLessThan(end(flight)[0] * 0.6);
  });

  it("bursts in the air when the fuse runs out before it lands", () => {
    const flight = grenadeFlight([0, 1.5, 0], grenadeVelocity([0.6, 0.8, 0], 1, [0, 0, 0]), 0.6, ground);
    expect(flight.impact).toBe(-1);
    expect(flight.airborne).toBe(true);
    expect(end(flight)[1]).toBeGreaterThan(3);
  });
});
