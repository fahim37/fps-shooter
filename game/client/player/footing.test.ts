import { describe, expect, it } from "vitest";
import { Footing } from "./footing";
import { wrapAngle } from "./spring";

const dt = 1 / 60;

describe("planted feet", () => {
  it("stay put while the body looks about", () => {
    const f = new Footing();
    f.stand(1, 2, 0);
    for (let i = 0; i < 120; i++) {
      f.update(dt, 1, 2, Math.sin(i / 10) * 0.25, Math.cos(i / 10) * 1.5);
      for (const foot of f.feet) expect([foot.x, foot.z, foot.yaw, foot.step]).toEqual([1, 2, 0, 1]);
    }
  });

  it("step round after a turn, one at a time, and end up square", () => {
    const f = new Footing();
    f.stand(0, 0, 0);
    let yaw = 0, steps = 0, both = 0;
    let was = [1, 1];
    for (let i = 0; i < 90; i++) {
      const turning = yaw < 1.57 ? 6 : 0;
      yaw = Math.min(1.57, yaw + turning * dt);
      f.update(dt, 0, 0, yaw, turning);
      const now = f.feet.map((foot) => foot.step);
      now.forEach((s, k) => { if (s < was[k]) steps++; });
      if (now[0] < 0.6 && now[1] < 0.6) both++;
      was = now;
    }
    expect(steps).toBeGreaterThanOrEqual(2);
    expect(steps).toBeLessThanOrEqual(5);
    expect(both).toBe(0);
    for (const foot of f.feet) expect(Math.abs(wrapAngle(foot.yaw - yaw))).toBeLessThan(0.3);
  });

  it("are never left facing far off a whipped turn", () => {
    const f = new Footing();
    f.stand(0, 0, 0);
    f.update(dt, 0, 0, Math.PI, 40);
    for (const foot of f.feet) expect(Math.abs(wrapAngle(foot.yaw - Math.PI))).toBeLessThanOrEqual(1.2501);
  });

  it("are brought in under a body that stopped over a long stride", () => {
    const f = new Footing();
    f.plant(0, 0.4, 0, 0);
    f.plant(1, -0.4, 0, 0);
    let highest = 0;
    for (let i = 0; i < 60; i++) {
      f.update(dt, 0, 0, 0, 0);
      highest = Math.max(highest, f.lift(0), f.lift(1));
    }
    for (const foot of f.feet) expect(Math.hypot(foot.x, foot.z)).toBeLessThan(0.03);
    expect(highest).toBeGreaterThan(0.04);
    expect(highest).toBeLessThan(0.11);
  });

  it("do nothing on a frame that takes no time", () => {
    const f = new Footing();
    f.plant(0, 0.4, 0, 0);
    f.plant(1, -0.4, 0, 0);
    f.update(dt, 0, 0, 0, 0);
    const before = JSON.stringify(f);
    for (let i = 0; i < 5; i++) f.update(0, 0, 0, 0, 0);
    expect(JSON.stringify(f)).toBe(before);
  });
});
