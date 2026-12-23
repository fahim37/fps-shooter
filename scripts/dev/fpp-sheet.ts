// Contact sheet of first-person poses in one image. Every tile is posed live, without a page load.
// Usage: npx tsx scripts/dev/fpp-sheet.ts <out.png> <columns> <tile width> <query> [query...]
//   e.g. fpp-sheet.ts out/guns.png 3 640 "weapon=ar" "weapon=smg" "weapon=ar&ads=1"
//   "weapon=knife&inspect=0..5/0.25" makes one tile per step. The queries are the rig viewer's (app/dev/rig/page.tsx).
//   CROP=x,y,w,h (0..1 of the picture) keeps only that part of every tile. BASE=http://localhost:3107 picks the server.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const BASE = process.env.BASE ?? "http://localhost:3107";

function expand(query: string): string[] {
  const m = /(\w+)=(-?[\d.]+?)\.\.(-?[\d.]+)\/([\d.]+)/.exec(query);
  if (!m) return [query];
  const [all, key, from, to, step] = m;
  const out: string[] = [];
  for (let t = Number(from); t <= Number(to) + 1e-6; t += Number(step)) out.push(query.replace(all, `${key}=${t.toFixed(3)}`));
  return out;
}

async function main() {
  const [out, columns, width, ...queries] = process.argv.slice(2);
  if (!queries.length) throw new Error("usage: fpp-sheet.ts <out.png> <columns> <tile width> <query>...");
  mkdirSync(dirname(out), { recursive: true });
  const shots = queries.flatMap(expand);
  const crop = (process.env.CROP ?? "0,0,1,1").split(",").map(Number);
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.addInitScript("window.__name = (f) => f");
    page.on("pageerror", (e) => console.log("[pageerror]", e.message));
    await page.goto(`${BASE}/dev/rig?fpp=1&weapon=ar`);
    await page.waitForFunction(() => !!(window as unknown as { __rig?: unknown }).__rig, null, { timeout: 60000 });
    await page.waitForTimeout(700);
    const image = await page.evaluate(({ shots, cols, w, crop }) => {
      const { __rig: rig } = window as unknown as { __rig: { show: (q: string) => HTMLCanvasElement } };
      const [cx, cy, cw, ch] = crop;
      const h = Math.round((w * 9 * ch) / (16 * cw));
      const sheet = document.createElement("canvas");
      sheet.width = w * cols; sheet.height = h * Math.ceil(shots.length / cols);
      const g = sheet.getContext("2d")!;
      g.font = "12px monospace";
      shots.forEach((q, i) => {
        const x = (i % cols) * w, y = Math.floor(i / cols) * h;
        const frame = rig.show(q);
        g.drawImage(frame, cx * frame.width, cy * frame.height, cw * frame.width, ch * frame.height, x, y, w - 2, h - 2);
        g.fillStyle = "#000a"; g.fillRect(x, y, g.measureText(q).width + 8, 16);
        g.fillStyle = "#fff"; g.fillText(q, x + 4, y + 12);
      });
      return sheet.toDataURL("image/png").split(",")[1];
    }, { shots, cols: Number(columns), w: Number(width), crop });
    writeFileSync(out, Buffer.from(image, "base64"));
  } finally { await browser.close(); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
