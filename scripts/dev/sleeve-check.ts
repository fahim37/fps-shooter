// Looks for any frame of a weapon's moves in which an open sleeve or the elbow's inside shows in first person.
// The rig viewer paints the inside of the sleeves magenta (&backfaces=1); this counts it, posing live.
// Usage: npx tsx scripts/dev/sleeve-check.ts [webBase] [weapons, e.g. knife,ar]
import { chromium } from "playwright-core";
import { POSES } from "./poses";

/** Magenta pixels (at half size) that count as a visible opening. */
const ALLOWED = 6;

async function check(base: string, weapon: string) {
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    await page.addInitScript("window.__name = (f) => f");
    await page.goto(`${base}/dev/rig?fpp=1&backfaces=1&weapon=ar`);
    await page.waitForFunction(() => !!(window as unknown as { __rig?: unknown }).__rig, null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const seen = await page.evaluate(({ weapon, poses, allowed }) => {
      const { __rig: rig } = window as unknown as { __rig: { show(q: string): HTMLCanvasElement } };
      const small = new OffscreenCanvas(480, 270), g = small.getContext("2d", { willReadFrequently: true })!;
      const hits: string[] = [];
      for (const pose of poses) {
        g.drawImage(rig.show(`${pose}&weapon=${weapon}&backfaces=1`), 0, 0, 480, 270);
        const d = g.getImageData(0, 0, 480, 270).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 190 && d[i + 1] < 90 && d[i + 2] > 190) n++;
        if (n > allowed) hits.push(`${weapon} ${pose}: ${n} px`);
      }
      return hits;
    }, { weapon, poses: POSES[weapon], allowed: ALLOWED });
    console.log(`${weapon}: ${POSES[weapon].length} poses, ${seen.length ? `${seen.length} show an opening` : "all clean"}`);
    return seen;
  } finally { await browser.close(); }
}

async function main() {
  const [base = "http://localhost:3107", only] = process.argv.slice(2);
  const queue = only ? only.split(",") : Object.keys(POSES), hits: string[] = [];
  // Three browsers side by side.
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    for (let weapon = queue.shift(); weapon; weapon = queue.shift()) hits.push(...await check(base, weapon));
  }));
  console.log(hits.length ? hits.join("\n") : "no open sleeve in view");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
