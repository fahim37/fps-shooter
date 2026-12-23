import { describe, expect, it } from "vitest";
import { drawSeconds, inspectSeconds, nextSwing, sampleHandling, swingSeconds, type Handling } from "./handling";
import type { WeaponId } from "../../shared/weapons";

type Play = { name: string; seconds: number; at(t: number): Handling };
const plays = (w: WeaponId, cuts: number): Play[] => [
  { name: "draw", seconds: drawSeconds(w), at: (t) => sampleHandling(w, -1, -1, t) },
  { name: "inspect", seconds: inspectSeconds(w), at: (t) => sampleHandling(w, -1, -1, -1, undefined, { sinceInspect: t }) },
  { name: "heavy", seconds: swingSeconds(w, true), at: (t) => sampleHandling(w, -1, t, -1, undefined, { heavy: true }) },
  ...Array.from({ length: cuts }, (_, swing) => ({ name: `cut ${swing}`, seconds: swingSeconds(w, false, swing), at: (t: number) => sampleHandling(w, -1, t, -1, undefined, { swing }) })),
];
const rest = (w: WeaponId) => sampleHandling(w, -1, -1, -1);
const whole = (deg: number) => Math.abs(deg / 360 - Math.round(deg / 360));

describe("blade clips", () => {
  it.each([["knife", 3], ["katana", 4]] as [WeaponId, number][])("brings the %s back to exactly where it is held", (w, cuts) => {
    const held = rest(w);
    for (const play of plays(w, cuts)) {
      const end = play.at(play.seconds - 1e-6);
      for (let i = 0; i < 3; i++) expect(end.gun[i], `${play.name} place ${i}`).toBeCloseTo(held.gun[i], 3);
      for (let i = 3; i < 6; i++) expect(whole(((end.gun[i] - held.gun[i]) * 180) / Math.PI), `${play.name} turn ${i}`).toBeLessThan(0.005);
      expect(whole(end.spin), `${play.name} spin`).toBeLessThan(1e-3);
      expect(whole(end.twirl), `${play.name} twirl`).toBeLessThan(1e-3);
      expect(end.loose + end.away + end.safe + end.bite, play.name).toBeLessThan(1e-3);
      for (const f of [...end.fingers, ...end.leftFingers]) expect(Math.abs(f), `${play.name} fingers`).toBeLessThan(1e-2);
      expect(end.sheathPull).toBeCloseTo(held.sheathPull, 3);
    }
  });

  it("only changes the handle in the hand while the two lie together", () => {
    for (const play of plays("knife", 3)) {
      let before = play.at(0);
      for (let t = 0.004; t < play.seconds; t += 0.004) {
        const now = play.at(t);
        if (now.held !== before.held) {
          const shut = Math.min(now.safe, now.bite) > 0.9, open = Math.max(now.safe, now.bite) < 0.13;
          expect(shut || open || now.loose > 0.9, `${play.name} at ${t.toFixed(3)}`).toBe(true);
        }
        before = now;
      }
    }
  });

  it("never lets the knife be turned round while it is held fast", () => {
    for (const play of plays("knife", 3)) for (let t = 0; t < play.seconds; t += 0.01) {
      const now = play.at(t);
      if (now.loose < 0.02) expect(whole(now.spin), `${play.name} at ${t.toFixed(2)}`).toBeLessThan(0.03);
    }
  });

  it("draws the katana for the first cut, then carries on until it is back in its scabbard", () => {
    expect(nextSwing("katana", -1, Infinity, false)).toBe(0);
    expect([0, 1, 2, 3].map((last) => nextSwing("katana", last, 0.7, false))).toEqual([1, 2, 3, 1]);
    expect(nextSwing("katana", 2, 5, false)).toBe(0);
    expect(nextSwing("katana", 0, 1.1, true)).toBe(3);
    // Sheathed at the start of the draw cut, out by the time it strikes.
    expect(sampleHandling("katana", -1, 0, -1, undefined, { swing: 0 }).sheathPull).toBeLessThan(0.05);
    expect(sampleHandling("katana", -1, 0.08, -1, undefined, { swing: 0 }).sheathPull).toBeGreaterThan(0.75);
  });
});
