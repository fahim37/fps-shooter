import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { ElbowLag, Spring, ViewMotion, type ViewMotionInput } from "./viewMotion";

const still = (): ViewMotionInput => ({ view: new THREE.Quaternion(), yaw: 0, speed: 0, moveYaw: 0, grounded: true, stride: 0, sprint: 0, crouch: false, ads: 0, swing: 0 });
const turned = (yaw: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

describe("first-person arm weight", () => {
  it("settles a spring the same way at any frame rate", () => {
    const run = (fps: number) => {
      const s = new Spring();
      s.v = 2;
      for (let i = 0; i < fps / 4; i++) s.step(0.1, 13, 0.55, 1 / fps);
      return s.x;
    };
    expect(run(240)).toBeCloseTo(run(60), 6);
    expect(run(24)).toBeCloseTo(run(60), 6);
  });

  it("trails a turn, swings past it and comes to rest", () => {
    const m = new ViewMotion();
    m.update(1 / 60, still());
    // A quarter second of turning left, then stopped.
    const yaw: number[] = [];
    for (let i = 1; i <= 90; i++) {
      m.update(1 / 60, { ...still(), view: turned(5 * Math.min(i / 60, 0.25)) });
      yaw.push(m.turn.y);
    }
    expect(Math.min(...yaw.slice(0, 18))).toBeLessThan(-0.05);
    expect(Math.max(...yaw.slice(18))).toBeGreaterThan(0.004);
    expect(Math.abs(yaw[89])).toBeLessThan(0.004);
  });

  it("is dropped by a landing and hardly moves with the sights up", () => {
    const land = (ads: number) => {
      const m = new ViewMotion();
      for (let i = 0; i < 36; i++) m.update(1 / 60, { ...still(), ads, grounded: false });
      let low = 0;
      for (let i = 0; i < 20; i++) { m.update(1 / 60, { ...still(), ads }); low = Math.min(low, m.place.y); }
      return low;
    };
    expect(land(0)).toBeLessThan(-0.006);
    expect(Math.abs(land(1))).toBeLessThan(0.0015);
  });

  it("puts the weight down as each foot lands", () => {
    const m = new ViewMotion();
    const at = (stride: number) => { for (let i = 0; i < 120; i++) m.update(1 / 60, { ...still(), speed: 6, stride }); return m.place.y; };
    expect(at(Math.PI)).toBeLessThan(at(Math.PI * 1.5) - 0.004);
  });

  it("never lets an elbow fall further behind its hand than a wrist bends", () => {
    const lag = new ElbowLag(), elbow = new THREE.Vector3(), wrist = new THREE.Vector3(), want = new THREE.Vector3();
    for (let i = 0; i < 60; i++) {
      const a = i * 0.35;
      wrist.set(Math.cos(a) * 0.12, Math.sin(a) * 0.12, -0.4);
      want.copy(wrist).add(elbow.set(0.1, -0.2, 0.08));
      lag.follow(elbow.copy(want), wrist, 1 / 60);
      expect(elbow.distanceTo(wrist)).toBeCloseTo(want.distanceTo(wrist), 5);
      expect(elbow.clone().sub(wrist).angleTo(want.clone().sub(wrist))).toBeLessThan(0.55);
    }
  });
});
