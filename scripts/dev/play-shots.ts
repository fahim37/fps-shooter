// Pictures from a real match, as the player sees it: every weapon held, walking, running, firing and reloading.
// Needs the web server and the game server; a production build is steadier, as a hot reload ends the match.
// ONLY=grenade or ONLY=knife,pistol takes just those; ONLY=body the player from outside. Usage: npx tsx scripts/dev/play-shots.ts <outDir> [webBase] [gameServer] [quality]
import { chromium, type Page } from "playwright-core";
import { Client } from "@colyseus/sdk";
import type { Game } from "../../game/client/core/game";
import type { MatchState } from "../../game/shared/schema";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** The page's Game, found through the HUD's React props. */
function game<T>(page: Page, read: (game: Game) => T) {
  return page.locator(".hud-layer").evaluate((element, body) => {
    type Fiber = { memoizedProps?: { game?: Game }; return?: Fiber };
    const key = Object.keys(element).find((name) => name.startsWith("__reactFiber"))!;
    let fiber = (element as unknown as Record<string, Fiber>)[key];
    while (fiber && !fiber.memoizedProps?.game) fiber = fiber.return!;
    return new Function("game", `return (${body})(game)`)(fiber.memoizedProps!.game!);
  }, read.toString()) as Promise<T>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const [out, base = "http://localhost:3107", server = "ws://localhost:2567", quality = "medium"] = process.argv.slice(2);
  if (!out) throw new Error("usage: play-shots.ts <outDir> [webBase] [gameServer] [quality]");
  mkdirSync(out, { recursive: true });
  const only = process.env.ONLY?.split(","), wanted = (part: string) => !only || only.includes(part);
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const room = await new Client(server).create<MatchState>("match", { name: "Camera", char: 0, create: { mode: "tdm", maxPlayers: 2, bots: 0, private: true, roomName: "Pictures" } });
  room.onMessage("*", () => {});
  const shot = (name: string) => page.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 88 });
  try {
    await page.addInitScript((q) => localStorage.setItem("hollowmere.settings.v1", JSON.stringify({ quality: q, adaptiveResolution: false })), quality);
    await page.goto(`${base}/?room=${room.roomId}`);
    const button = page.getByRole("button", { name: /JOIN (THIS )?ROOM/ });
    await button.waitFor({ timeout: 60000 });
    await sleep(2500);
    if (await page.locator('[class*="HowToPlay"]').count()) await page.keyboard.press("Escape");
    await button.click();
    const play = page.getByRole("button", { name: "PLAY IN A WINDOW" });
    await play.waitFor({ timeout: 60000 });
    for (let i = 0; i < 150 && room.state.phase !== "live"; i++) await sleep(200);
    await play.click();
    await page.waitForFunction(() => !!document.pointerLockElement);
    await sleep(2500);
    const keys = page.keyboard;
    // Toward the middle of the map, not the wall behind the spawn. A hot reload in the middle of a match
    // breaks its controls, so it is reported.
    let reloads = 0;
    page.on("console", (m) => { if (/\[Fast Refresh\] (done|performing)/.test(m.text())) reloads++; });
    await game(page, (g) => { const l = g.local!; l.yaw = Math.atan2(l.ms.x, l.ms.z); l.pitch = -0.02; });
    await sleep(300);
    const holding = async (slot: string) => { const w = await game(page, (g) => g.local!.weapon); if (slot === "Digit3" ? w !== "knife" : slot === "Digit2" ? w !== "pistol" : w === "knife") console.log(`${slot} left ${w} in hand${reloads ? ` after ${reloads} hot reloads` : ""}`); };
    for (const [slot, name] of [["Digit1", "primary"], ["Digit2", "pistol"], ["Digit3", "knife"]] as const) {
      if (!wanted(name)) continue;
      await keys.press(slot);
      await sleep(1700);
      await holding(slot);
      await shot(`${name}-rest`);
      await keys.down("KeyW"); await sleep(500); await shot(`${name}-walk`);
      await keys.down("ShiftLeft"); await sleep(600); await shot(`${name}-run`);
      await keys.up("ShiftLeft"); await keys.up("KeyW"); await sleep(400);
      await page.mouse.down(); await sleep(70); await shot(`${name}-fire`); await page.mouse.up(); await sleep(name === "knife" ? 420 : 300); await shot(`${name}-after`);
      if (name === "knife") { await sleep(1900); await keys.press("KeyT"); for (const at of [350, 900, 1300, 2500]) { await sleep(at === 350 ? 350 : at === 900 ? 350 : at === 1300 ? 250 : 900); await shot(`knife-inspect-${at}`); } }
      else { await keys.press("KeyR"); await sleep(800); await shot(`${name}-reload`); await sleep(2600); }
    }
    // The grenade: pin pulled, arm cocked, thrown, and the weapon taken up again.
    if (wanted("grenade")) {
      await keys.press("Digit1");
      await sleep(1300);
      // Each picture itself takes a tenth of a second or so: they are named by order, not time.
      await keys.down("KeyG");
      for (let i = 1; i <= 8; i++) { await sleep(40); await shot(`grenade-${i}`); }
      await sleep(300); await shot("grenade-ready");
      await keys.up("KeyG");
      for (let i = 1; i <= 6; i++) { await sleep(20); await shot(`throw-${i}`); }
      // On its way, landing and lying there.
      for (let i = 1; i <= 5; i++) { await sleep(250); await shot(`flight-${i}`); }
    }
    // The same from outside (V).
    if (wanted("body")) {
      await keys.press("Digit1"); await sleep(1300);
      await keys.press("KeyV"); await sleep(600);
      await shot("body-rest");
      await keys.down("KeyG"); await sleep(1000); await shot("body-ready"); await keys.up("KeyG");
      for (let i = 1; i <= 4; i++) { await sleep(20); await shot(`body-throw-${i}`); }
      await sleep(900); await keys.down("KeyW"); await keys.down("ShiftLeft"); await sleep(900); await shot("body-run"); await keys.up("ShiftLeft"); await keys.up("KeyW");
      await keys.press("KeyV");
    }
  } finally {
    await room.leave();
    await browser.close();
  }
  console.log(errors.length ? `page errors:\n${[...new Set(errors)].join("\n")}` : "no page errors");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
