// Looks for wrists bent as no wrist bends, in every frame of every weapon's moves in first person.
// A real one goes about 60 degrees toward the palm or the back of the hand, but only 35 toward the
// little finger and 20 toward the thumb.
// Usage: npx tsx scripts/dev/wrist-check.ts [webBase] [weapons, e.g. knife,ar]
import { chromium } from "playwright-core";
import { POSES } from "./poses";

/** Degrees: toward the palm or back, the little finger, the thumb. A little past them passes for a glove's give. */
const BEND = 63, ULNAR = 38, RADIAL = 26;
interface Wrist { pose: string; side: string; bend: number; aside: number; over: number }

async function check(base: string, weapon: string) {
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
    await page.addInitScript("window.__name = (f) => f");
    await page.goto(`${base}/dev/rig?fpp=1&weapon=ar`);
    await page.waitForFunction(() => !!(window as unknown as { __rig?: unknown }).__rig, null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const seen = await page.evaluate(({ weapon, poses, limits }) => {
      type Bone = { matrixWorld: { elements: number[] } };
      const { __rig: rig, __rigs: rigs } = window as unknown as { __rig: { show(q: string): HTMLCanvasElement }; __rigs: { inst: { bones: Map<string, Bone> } }[] };
      const out: Wrist[] = [];
      for (const pose of poses) {
        // At the arms' own lens (VIEWMODEL_FOV) they are drawn as they are, not stretched.
        rig.show(`${pose}&weapon=${weapon}&fov=58`);
        for (const side of ["r", "l"]) {
          const h = rigs[0].inst.bones.get(`hand_${side}`)!.matrixWorld.elements, e = rigs[0].inst.bones.get(`lowerarm_${side}`)!.matrixWorld.elements;
          // In front of the eye (0, 1.62, 0) and inside the picture, or nobody sees it.
          const x = h[12], y = h[13] - 1.62, z = -h[14];
          if (z < 0.05 || Math.abs(y) > z * 0.6 || Math.abs(x) > z * 1.05) continue;
          const back = [e[12] - h[12], e[13] - h[13], e[14] - h[14]], n = Math.hypot(...back);
          const along = (k: number) => (back[0] * h[k] + back[1] * h[k + 1] + back[2] * h[k + 2]) / n / Math.hypot(h[k], h[k + 1], h[k + 2]);
          const deg = 180 / Math.PI, bend = Math.atan2(along(0), -along(4)) * deg, aside = Math.asin(Math.max(-1, Math.min(1, along(8)))) * deg;
          const over = Math.hypot(bend / limits.bend, aside / (aside > 0 ? limits.radial : limits.ulnar));
          out.push({ pose, side, bend: Math.round(bend), aside: Math.round(aside), over });
        }
      }
      return out;
    }, { weapon, poses: POSES[weapon], limits: { bend: BEND, ulnar: ULNAR, radial: RADIAL } });
    const bad = seen.filter((w) => w.over > 1);
    console.log(`${weapon}: ${seen.length} wrists seen, ${bad.length} bent too far`);
    // The worst of every stretch of a move.
    const runs = new Map<string, Wrist>();
    for (const w of bad) {
      const key = `${w.side} ${w.pose.replace(/=([\d.]+)/, (_, t) => `~${Math.floor(Number(t) * 4) / 4}`)}`;
      if (w.over > (runs.get(key)?.over ?? 0)) runs.set(key, w);
    }
    return [...runs.values()].sort((a, b) => b.over - a.over).slice(0, 14).map((w) => `  ${weapon} ${w.side} ${w.pose.padEnd(30)} bend ${w.bend} aside ${w.aside}`);
  } finally { await browser.close(); }
}

async function main() {
  const [base = "http://localhost:3107", only] = process.argv.slice(2);
  const queue = only ? only.split(",") : Object.keys(POSES), found: string[] = [];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let weapon = queue.shift(); weapon; weapon = queue.shift()) found.push(...await check(base, weapon));
  }));
  console.log(found.length ? found.join("\n") : "every wrist bends as one can");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
