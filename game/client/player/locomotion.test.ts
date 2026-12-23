import { describe, expect, it } from "vitest";
import { GAITS, Locomotion, type Drive } from "./locomotion";
import { damp, Spring, wrapAngle } from "./spring";

const still: Drive = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, moveYaw: 0, crouch: false, grounded: true, sprint: 0, ads: 0 };

/** Where each body has got to. */
const places = new WeakMap<Locomotion, Drive>();

/** Plays `seconds` of `drive` at `fps`, moving the body on from where it was as fast as it says, and calls `each` after every frame. */
function play(move: Locomotion, seconds: number, drive: Partial<Drive>, fps = 60, each?: () => void) {
  const from = places.get(move) ?? still;
  const d: Drive = { ...still, x: from.x, z: from.z, ...drive };
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i++) {
    d.x += (-Math.sin(d.moveYaw) * d.speed) / fps;
    d.z += (-Math.cos(d.moveYaw) * d.speed) / fps;
    move.update(1 / fps, d, 0);
    each?.();
  }
  places.set(move, d);
}

const weight = (move: Locomotion, name: (typeof GAITS)[number]) => move.weights[GAITS.indexOf(name)];

describe("springs", () => {
  it("ends up in the same place whatever the frame rate", () => {
    for (const damping of [0.6, 1]) {
      const [slow, quick] = [30, 240].map((fps) => {
        const s = new Spring(12, damping);
        for (let i = 0; i < fps / 2; i++) s.step(1, 1 / fps);
        return s;
      });
      expect(slow.value).toBeCloseTo(quick.value, 6);
      expect(slow.velocity).toBeCloseTo(quick.velocity, 5);
    }
    expect(damp(damp(0, 1, 9, 0.02), 1, 9, 0.02)).toBeCloseTo(damp(0, 1, 9, 0.04), 10);
  });

  it("does not move on a frame that takes no time", () => {
    const s = new Spring(12, 0.6);
    s.value = 0.3;
    expect(s.step(1, 0)).toBe(0.3);
  });
});

describe("locomotion", () => {
  it("shares the pose between clips without ever leaving any of it out", () => {
    const move = new Locomotion();
    const sum = () => expect(move.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 1);
    play(move, 0.5, {}, 60, sum);
    play(move, 0.7, { speed: 3 }, 60, sum);
    play(move, 0.7, { speed: 8.4, sprint: 1 }, 60, sum);
    play(move, 0.7, { speed: 2.5, crouch: true }, 60, sum);
    play(move, 1.5, {}, 60, sum);
    // Nothing used on the way is still being sampled.
    expect(weight(move, "idle")).toBe(1);
    expect(move.weights.filter((w) => w > 0)).toHaveLength(1);
  });

  it("steps as often as the ground covered asks for, at any frame rate", () => {
    const strides = [30, 60, 144].map((fps) => {
      const move = new Locomotion();
      play(move, 1, { speed: 5.75 }, fps);
      let turns = 0, last = move.phase;
      play(move, 4, { speed: 5.75 }, fps, () => { turns += ((move.phase - last) % 1 + 1) % 1; last = move.phase; });
      return turns;
    });
    // 23 m in strides of 4.1 m.
    for (const s of strides) expect(s).toBeCloseTo((4 * 5.75) / 4.1, 0);
    expect(Math.max(...strides) - Math.min(...strides)).toBeLessThan(0.02);
  });

  it("faces the hips toward a strafe and steps the rest of the way across", () => {
    const move = new Locomotion();
    play(move, 1.5, { speed: 5.75, moveYaw: Math.PI / 2 });
    expect(move.reverse).toBe(false);
    expect(wrapAngle(move.hips)).toBeCloseTo(0.8, 2);
    expect(wrapAngle(move.axis - move.hips)).toBeCloseTo(Math.PI / 2 - 0.8, 2);
  });

  it("backpedals with the hips square to the way back, and does not flicker at the edge of it", () => {
    const move = new Locomotion();
    play(move, 1.5, { speed: 5.75, moveYaw: Math.PI });
    expect(move.reverse).toBe(true);
    expect(wrapAngle(move.hips)).toBeCloseTo(0, 2);
    play(move, 0.5, { speed: 5.75, moveYaw: 1.9 });
    expect(move.reverse).toBe(true);
    play(move, 0.5, { speed: 5.75, moveYaw: 1.6 });
    expect(move.reverse).toBe(false);
    play(move, 0.5, { speed: 5.75, moveYaw: 1.9 });
    expect(move.reverse).toBe(false);
  });

  it("leans into a start and back against a stop, then stands up straight", () => {
    const move = new Locomotion();
    play(move, 0.2, {});
    let ahead = 0, back = 0;
    // Yaw 0 runs toward -Z.
    play(move, 0.4, { speed: 5.75 }, 60, () => { ahead = Math.max(ahead, -move.leanZ); });
    play(move, 1, { speed: 5.75 });
    expect(Math.abs(move.leanZ)).toBeLessThan(0.01);
    play(move, 0.5, {}, 60, () => { back = Math.max(back, move.leanZ); });
    expect(ahead).toBeGreaterThan(0.08);
    expect(back).toBeGreaterThan(0.08);
    expect(Math.max(ahead, back)).toBeLessThan(0.2);
    play(move, 1.5, {});
    expect(Math.abs(move.leanZ)).toBeLessThan(0.002);
  });

  it("says when a body has come to a stop, once", () => {
    const move = new Locomotion();
    let stops = 0;
    play(move, 0.6, { speed: 5.75 }, 60, () => { if (move.stopped) stops++; });
    expect(stops).toBe(0);
    let speed = 5.75;
    const d = places.get(move)!;
    for (let i = 0; i < 60; i++) {
      // A remote player's smoothed speed dies away rather than ending.
      speed *= Math.exp(-10 / 60);
      move.update(1 / 60, { ...d, speed }, 0);
      if (move.stopped) stops++;
    }
    expect(stops).toBe(1);
    expect(move.moving).toBe(false);
  });

  it("gives at the knees after a fall and comes back up", () => {
    const move = new Locomotion();
    play(move, 0.2, {});
    let y = 0, vy = 6.4, dip = 0;
    for (let i = 0; i < 90; i++) {
      vy -= 20 / 60;
      y = Math.max(0, y + vy / 60);
      move.update(1 / 60, { ...still, y, grounded: y <= 0 && vy < 0 }, 0);
      if (i === 10) expect(move.air).toBeGreaterThan(0.8);
      dip = Math.max(dip, move.dip);
    }
    expect(dip).toBeGreaterThan(0.04);
    expect(dip).toBeLessThan(0.12);
    play(move, 1, {});
    expect(Math.abs(move.dip)).toBeLessThan(0.002);
    expect(move.air).toBeLessThan(0.001);
  });

  it("starts over after a respawn instead of running there", () => {
    const move = new Locomotion();
    play(move, 1, { speed: 5.75 });
    move.update(1 / 60, { ...still, x: 40, yaw: 2 }, 0);
    expect(move.landed).toBe(true);
    expect(move.go).toBeLessThan(0.01);
    expect(move.hips).toBeCloseTo(2, 6);
  });

  it("puts its feet down one after the other, as often as it strides", () => {
    for (const moveYaw of [0, Math.PI / 2, Math.PI]) {
      const move = new Locomotion();
      play(move, 1, { speed: 5.75, moveYaw });
      const steps: number[] = [];
      play(move, 3, { speed: 5.75, moveYaw }, 60, () => { if (move.step) steps.push(move.step); });
      expect(Math.abs(steps.length - (2 * 3 * 5.75) / move.stride)).toBeLessThan(1.5);
      steps.forEach((foot, i) => { if (i) expect(foot).toBe(-steps[i - 1]); });
    }
  });

  it("falls in with steps counted elsewhere, so that a foot is seen to land when one is heard", () => {
    for (const fps of [30, 144]) for (const moveYaw of [0, Math.PI]) {
      const move = new Locomotion(), d: Drive = { ...still, speed: 5.75, moveYaw, stride: 1.3 };
      let heard = 0, worst = 0;
      for (let i = 0; i < 5 * fps; i++) {
        const before = Math.floor(d.stride! / Math.PI);
        d.stride! += (Math.PI * 5.75) / 2.1 / fps;
        if (Math.floor(d.stride! / Math.PI) > before) heard = i;
        d.z += (moveYaw ? 5.75 : -5.75) / fps;
        move.update(1 / fps, d, 0);
        if (move.step && i > 2 * fps) worst = Math.max(worst, Math.min(i - heard, Math.round((2.1 / 5.75) * fps) - (i - heard)) / fps);
      }
      // Within a twentieth of a second, or the two frames a slow computer has in that.
      expect(worst).toBeLessThan(Math.max(0.05, 2.1 / fps));
    }
  });

  it("stands perfectly still on a frame that takes no time", () => {
    const move = new Locomotion(), d = { ...still, speed: 5.75, moveYaw: 1 };
    for (let i = 0; i < 30; i++) move.update(1 / 60, d, 0);
    move.update(0, d, 0);
    const before = JSON.stringify(move);
    for (let i = 0; i < 10; i++) move.update(0, d, 0);
    expect(JSON.stringify(move)).toBe(before);
  });
});
