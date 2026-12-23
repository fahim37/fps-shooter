// Writes the soldier's bind-pose arm joints, in each hand bone's own frame (mm), for sculpt.py.
// Needs the web dev server running. Usage: npx tsx scripts/assets/viewarms/joints.ts <out.json> [webBase]
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";

async function main() {
  const [out, base = "http://localhost:3107"] = process.argv.slice(2);
  if (!out) throw new Error("usage: joints.ts <out.json> [webBase]");
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
    await page.addInitScript("window.__name = (f) => f");
    await page.goto(`${base}/dev/rig?fpp=1`);
    await page.waitForFunction(() => !!(window as unknown as { __rig?: unknown }).__rig, null, { timeout: 60000 });
    const joints = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { __rigs, THREE } = window as any;
      const scene = __rigs[0].inst.template.scene;
      scene.updateMatrixWorld(true);
      const bones = new Map<string, { matrixWorld: { clone(): unknown } }>();
      scene.traverse((o: { isBone?: boolean; name: string; matrixWorld: { clone(): unknown } }) => { if (o.isBone) bones.set(o.name, o); });
      const result: Record<string, Record<string, { at: number[]; turn: number[] }>> = { l: {}, r: {} };
      const at = new THREE.Vector3(), turn = new THREE.Quaternion(), scale = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
      for (const side of ["l", "r"]) {
        (bones.get(`hand_${side}`)!.matrixWorld as unknown as { decompose(a: unknown, b: unknown, c: unknown): void }).decompose(at, turn, scale);
        const toHand = new THREE.Matrix4().compose(at, turn, one).invert();
        for (const [name, bone] of bones) {
          if (!name.endsWith(`_${side}`) || !/hand|arm|index|middle|ring|pinky|thumb|clavicle/.test(name)) continue;
          new THREE.Matrix4().multiplyMatrices(toHand, bone.matrixWorld).decompose(at, turn, scale);
          result[side][name.slice(0, -2)] = { at: at.toArray().map((v: number) => Number((v * 1000).toFixed(2))), turn: turn.toArray().map((v: number) => Number(v.toFixed(5))) };
        }
      }
      return result;
    });
    writeFileSync(out, JSON.stringify(joints, null, 1));
    for (const name of ["lowerarm", "upperarm", "index_01", "middle_03", "thumb_01", "thumb_02", "thumb_04_leaf"]) console.log(name, joints.r[name].at.join(" "), "|", joints.l[name].at.join(" "));
  } finally { await browser.close(); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
