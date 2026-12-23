import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createRoomWorld, initWorldData } from "./world";
import { getMap } from "../game/shared/map/maps";
import type { World } from "../game/shared/physics";
import { GRENADE_RADIUS, GRENADE_STEP_HZ, grenadeFlight, grenadeVelocity, nearestSurface } from "../game/shared/grenade";
import { MatchRoom } from "./MatchRoom";
import { GRENADE } from "../game/shared/weapons";

type V3 = [number, number, number];
const worlds: World[] = [];
beforeAll(async () => { await initWorldData(); for (const map of ["industrial", "village", "downtown"] as const) worlds.push(createRoomWorld(getMap(map))); }, 60_000);
afterAll(() => worlds.forEach((world) => world.free()));

/** Throws from around the map at every height and strength. */
function* throws() {
  for (const world of worlds) for (const [x, z] of [[-40, 20], [-30, -10], [-14, -2], [12, -22]]) for (const yaw of [0, 1.3, 2.6, 4.2]) for (const pitch of [-0.2, 0.15, 0.6]) {
    for (const power of [1, GRENADE.lobPower]) {
      yield { world, origin: [x, 1.52, z] as V3, vel: grenadeVelocity([-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)], power, [0, 0, 0]) };
    }
  }
}

it("sends the server's grenade exactly where the thrower's aiming arc said", () => {
  let checked = 0;
  for (const { world, origin, vel } of throws()) {
    const hits: { speed: number }[] = [], blasts: V3[] = [], state = new Map<string, { x: number; y: number; z: number }>();
    const room = Object.assign(Object.create(MatchRoom.prototype), {
      world, grenades: new Map(), grenadeSeq: 0, state: { grenades: state }, broadcast: (_: string, hit: { speed: number }) => hits.push(hit), explode: (_: unknown, at: V3) => blasts.push(at),
    }) as unknown as { spawnGrenade(p: object, origin: V3, vel: V3, cooked: number): void; stepGrenades(t: number): void };
    room.spawnGrenade({ id: "me", grenades: 1 }, origin, vel, 0);
    // The tick it goes off on moves it once more.
    const { points, impact } = grenadeFlight(origin, vel, GRENADE.fuseMs / 1000 + 1 / GRENADE_STEP_HZ, nearestSurface(world));
    for (let tick = 1; tick <= GRENADE.fuseMs / 1000 * GRENADE_STEP_HZ; tick++) {
      room.stepGrenades(0);
      const { x, y, z } = [...state.values()][0];
      expect([x, y, z]).toEqual(points[Math.min(tick, points.length - 1)]);
    }
    room.stepGrenades(Infinity);
    expect(blasts).toEqual([points[points.length - 1]]);
    // Every landing is heard.
    if (impact > 0) expect(hits.length).toBeGreaterThan(0);
    checked++;
  }
  expect(checked).toBe(3 * 4 * 4 * 3 * 2);
}, 60_000);

it("stays in the map, and lies on its ground at the end", () => {
  let still = 0, all = 0;
  for (const { world, origin, vel } of throws()) {
    const nearest = nearestSurface(world), flight = grenadeFlight(origin, vel, GRENADE.fuseMs / 1000, nearest);
    if (nearest(origin).distance < GRENADE_RADIUS) continue;
    for (const p of flight.points) expect(p[1]).toBeGreaterThan(GRENADE_RADIUS - 0.05);
    // It may end wedged against a second surface, but never inside one.
    expect(nearest(flight.points[flight.points.length - 1]).distance).toBeGreaterThan(GRENADE_RADIUS * 0.5);
    all++;
    if (flight.points.length < GRENADE.fuseMs / 1000 * GRENADE_STEP_HZ) still++;
  }
  expect(still / all).toBeGreaterThan(0.85);
}, 60_000);

it("times the fuse itself, whatever cook time a client claims", () => {
  const spawnGrenade = vi.fn();
  const room = Object.assign(Object.create(MatchRoom.prototype), { spawnGrenade, eyePos: () => [0, 1.5, 0] }) as MatchRoom;
  const player = { st: { alive: true, flags: 0, protectedUntil: 0 }, grenades: 2, cookingSince: Date.now() - 1500, vel: [0, 0, 0] };
  room.throwGrenade(player as never, { origin: [0, 1.5, 0], dir: [0, 0, -1], cooked: 3900 } as never);
  const cooked = spawnGrenade.mock.calls[0][3];
  expect(cooked).toBeGreaterThanOrEqual(1500);
  expect(cooked).toBeLessThan(1700);
});
