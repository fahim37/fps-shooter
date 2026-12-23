// Solves how every gun is held against the real meshes (game/client/dev/gripSolver.ts) and writes
// the poses to game/shared/generated/grips.json. Needs the web dev server running.
// Usage: npx tsx scripts/dev/grip-bake.ts [webBase] [weapon or weapon.side.pose,...]
//   e.g. grip-bake.ts http://localhost:3107 ar,pistol.right.grip
// Poses are solved side by side, one browser process each (JOBS=n, by default a third of the CPU's threads).
// Prints, per hand pose, the share of the hand's inner skin lying on the gun and how close each
// part of it ends up (mm, negative is inside the gun).
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import type { BakeResult } from "../../game/client/dev/gripSolver";
import type { BakedGrip } from "../../game/client/player/grip";

const WEAPONS = ["ar", "smg", "shotgun", "sniper", "pistol", "knife", "katana", "grenade"];
const OUT = join(process.cwd(), "game/shared/generated/grips.json");
type Bench = { __grips: { names(w: string): string[]; bake(w: string, only?: string): Promise<BakeResult> } };

async function open(base: string) {
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
  await page.addInitScript("window.__name = (f) => f");
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(`${base.replace(/\/$/, "")}/dev/rig?fpp=1`);
  await page.waitForFunction(() => !!(window as unknown as { __rigs?: unknown[] }).__rigs?.length, null, { timeout: 60000 });
  return { browser, page };
}

async function main() {
  const [base = "http://localhost:3107", list] = process.argv.slice(2);
  const first = await open(base);
  const jobs: { weapon: string; pose: string }[] = [];
  for (const item of list ? list.split(",") : WEAPONS) {
    const [weapon, ...pose] = item.split(".");
    const names = pose.length ? [pose.join(".")] : await first.page.evaluate((w) => (window as unknown as Bench).__grips.names(w), weapon);
    jobs.push(...names.map((name) => ({ weapon, pose: name })));
  }
  const workers = Math.min(jobs.length, Number(process.env.JOBS) || Math.max(1, Math.floor(availableParallelism() / 3)));
  const benches = [first, ...await Promise.all(Array.from({ length: workers - 1 }, () => open(base)))];
  const solved: { weapon: string; pose: string; result: BakeResult }[] = [];
  try {
    const queue = [...jobs];
    await Promise.all(benches.map(async ({ page }) => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const result = await page.evaluate((j) => (window as unknown as Bench).__grips.bake(j.weapon, j.pose), job);
        solved.push({ ...job, result });
        for (const [pose, r] of Object.entries(result.report)) {
          const fingers = Object.entries(r.fingers).map(([name, gaps]) => `${name} ${gaps.join("/")}`).join("  ");
          console.log(`${`${job.weapon}.${pose}`.padEnd(20)} ${String(r.on).padStart(3)}% on  palm ${String(r.palm).padStart(5)}  ${fingers}${r.trigger === undefined ? "" : `  trigger off ${r.trigger}`}${r.thumb === undefined ? "" : `  thumb off ${r.thumb}`}  deepest ${r.deepest}  moved ${r.fit.join("/")}  (${Math.round(result.ms / 1000)} s)`);
          if (process.env.GRIP_AT) console.log(`${"".padEnd(20)} ${Object.entries(r.at).map(([k, v]) => `${k} ${v.join(",")}`).join("  ")}`);
        }
      }
    }));
  } finally { await Promise.all(benches.map((b) => b.browser.close())); }
  const grips = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, BakedGrip>;
  for (const { weapon, result } of solved) {
    const kept = grips[weapon] ??= { fingers: result.grip.fingers, right: {}, left: {} };
    kept.fingers = result.grip.fingers;
    Object.assign(kept.right, result.grip.right);
    Object.assign(kept.left, result.grip.left);
  }
  // One hand pose per line: the file stays readable in a diff.
  const text = JSON.stringify(grips, null, 1).replace(/\[\s+([^\[\]{}]+?)\s+\]/g, (_, items: string) => `[${items.replace(/\s+/g, " ")}]`);
  writeFileSync(OUT, `${text}\n`);
  console.log("wrote", OUT);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
