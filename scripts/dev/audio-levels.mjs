// Renders the game's synthesized sounds offline in headless Chrome and measures them, for the
// engine at a git ref ("old", HEAD unless REF is set) and the working tree ("new").
// Usage (from the project root, Chrome installed): node scripts/dev/audio-levels.mjs [filter] [out folder]
//   With an out folder it also draws a waveform and spectrogram of each sound, old beside new.
//   The filter is a regular expression over sound names. RUNS=5 averages more renders (sounds vary).
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const require = createRequire(path.join(root, "package.json"));
const esbuild = require("esbuild");
const { chromium } = require("playwright-core");
const [filter = "", outDir] = process.argv.slice(2);
const ref = process.env.REF ?? "HEAD", runs = Number(process.env.RUNS ?? 3);

/** Reads game/client/core files from the git ref instead of the disk, so the old engine keeps its own modules. */
const fromRef = {
  name: "from-ref",
  setup(build) {
    build.onLoad({ filter: /game[\\/]client[\\/]core[\\/].*\.ts$/ }, ({ path: file }) => {
      const rel = path.relative(root, file).replaceAll("\\", "/");
      return { contents: execSync(`git show ${ref}:${rel}`, { cwd: root, maxBuffer: 1 << 26 }).toString(), loader: "ts" };
    });
  },
};

async function bundle(name, plugins = []) {
  const out = await esbuild.build({
    entryPoints: [path.join(root, "game/client/core/audio.ts")], plugins,
    bundle: true, write: false, format: "iife", globalName: name, platform: "browser", logLevel: "silent",
  });
  return out.outputFiles[0].text;
}

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.goto("about:blank");
for (const s of await Promise.all([bundle("OldAudio", [fromRef]), bundle("NewAudio")])) await page.addScriptTag({ content: s });

const results = await page.evaluate(async ({ filter, runs, draw }) => {
  // Chrome's compressor starts out clamped down: sounds are played once it has let go.
  const SR = 48000, LEAD = 0.6;
  const at = (z, x = 0) => ({ x, y: 0, z: -z });
  const own = (w) => (a) => a.shot(w, undefined, true);
  /** `n` own shots at a gun's real rate, working its action between them as the game does. */
  const burst = (w, rpm, n) => (a, when) => { for (let i = 0; i < n; i++) when((i * 60) / rpm, () => { a.shot(w, undefined, true); a.cycle(w); }); };
  /** Everyone firing at once: your rifle over six others. */
  const firefight = (a, when) => {
    burst("ar", 600, 15)(a, when);
    ["ar", "smg", "ar", "shotgun", "sniper", "pistol"].forEach((w, p) => {
      for (let i = 0; i < 8; i++) when(0.03 * p + i * [0.1, 0.07, 0.1, 0.4, 0.67, 0.32][p], () => a.shot(w, at(10 + p * 8, p * 4 - 10), false, p % 2 ? "ally" : "enemy"));
    });
  };
  const flourish = [[0.2, "clack"], [0.3, "clack"], [0.42, "clack"], [0.52, "clack"], [0.66, "clack"], [0.86, "latch"], [1.05, "air"], [1.53, "clack"], [1.78, "clack"], [1.82, "air"], [2.07, "clack"], [2.39, "clack"], [2.45, "air"]];
  // name: [seconds rendered, what to play, the volume it is heard at]
  const sounds = {
    "ar own": [1.6, own("ar")], "smg own": [1.4, own("smg")], "shotgun own": [2, own("shotgun")],
    "sniper own": [2.4, own("sniper")], "pistol own": [2, own("pistol")],
    "ar enemy 15 m": [1.6, (a) => a.shot("ar", at(15), false, "enemy")], "ar ally 15 m": [1.6, (a) => a.shot("ar", at(15), false, "ally")],
    "smg enemy 15 m": [1.4, (a) => a.shot("smg", at(15), false, "enemy")], "shotgun enemy 15 m": [2, (a) => a.shot("shotgun", at(15), false, "enemy")],
    "sniper enemy 15 m": [2.4, (a) => a.shot("sniper", at(15), false, "enemy")], "pistol enemy 15 m": [2, (a) => a.shot("pistol", at(15), false, "enemy")],
    "ar enemy 5 m": [1.6, (a) => a.shot("ar", at(5), false, "enemy")], "ar enemy 25 m": [1.8, (a) => a.shot("ar", at(25), false, "enemy")], "sniper enemy 40 m": [2.4, (a) => a.shot("sniper", at(40), false, "enemy")], "ar enemy 40 m": [1.8, (a) => a.shot("ar", at(40), false, "enemy")], "ar enemy 70 m": [1.8, (a) => a.shot("ar", at(70), false, "enemy")],
    "smg enemy 70 m": [1.6, (a) => a.shot("smg", at(70), false, "enemy")], "shotgun enemy 70 m": [2, (a) => a.shot("shotgun", at(70), false, "enemy")],
    "sniper enemy 70 m": [2.4, (a) => a.shot("sniper", at(70), false, "enemy")], "pistol enemy 70 m": [2, (a) => a.shot("pistol", at(70), false, "enemy")],
    "ar auto x12": [2.4, burst("ar", 600, 12)], "smg auto x16": [2.2, burst("smg", 880, 16)], "pistol x5": [2.8, burst("pistol", 190, 5)],
    "shotgun x4": [3, burst("shotgun", 150, 4)], "sniper x3": [3.6, burst("sniper", 90, 3)], "firefight": [4, firefight],
    "ar reload": [2.4, (a) => a.reload("ar", 1.9)], "smg reload": [2.2, (a) => a.reload("smg", 1.65)], "sniper reload": [3, (a) => a.reload("sniper", 2.5)],
    "shotgun reload": [2.8, (a) => a.reload("shotgun", 2.25)], "pistol reload": [3.1, (a) => a.reload("pistol", 2.6)],
    "shotgun pump": [0.8, (a) => a.cycle("shotgun")], "sniper bolt": [0.9, (a) => a.cycle("sniper")], "pistol cock": [0.6, (a) => a.cycle("pistol")],
    "dry fire": [0.4, (a) => a.dryFire()], "switch weapon": [0.7, (a) => a.switchWeapon()],
    "knife clack": [0.5, (a) => a.bladeCue("clack")], "knife latch": [0.5, (a) => a.bladeCue("latch")], "knife air": [0.6, (a) => a.bladeCue("air")],
    "knife inspect": [3, (a, when) => { for (const [t, cue] of flourish) when(t, () => a.bladeCue(cue)); }],
    "knife swing": [0.6, (a) => a.swing("knife", undefined, 0)], "knife swing heavy": [0.8, (a) => a.swing("knife", undefined, 0, true)],
    "katana swing": [0.8, (a) => a.swing("katana", undefined, 0)], "katana swing heavy": [1, (a) => a.swing("katana", undefined, 0, true)],
    "katana draw": [1.6, (a) => a.bladeDraw("katana")], "katana air": [0.7, (a) => a.bladeCue("air", "katana")], "katana latch": [0.4, (a) => a.bladeCue("latch", "katana")], "slash": [0.7, (a) => a.slash(false)], "slash backstab": [0.8, (a) => a.slash(true)],
    "hitmarker body": [0.3, (a) => a.hitmarker(false)], "hitmarker head": [0.5, (a) => a.hitmarker(true)],
    "elimination": [0.6, (a) => a.elimination(false)], "elimination head": [0.6, (a) => a.elimination(true)],
    "explosion 6 m": [4, (a) => a.explosion(at(6))], "explosion 25 m": [4, (a) => a.explosion(at(25))], "explosion 60 m": [4, (a) => a.explosion(at(60))],
    "step stone run": [0.4, (a) => a.footstep(true, undefined, 0.15, 0.5)], "step earth run": [0.4, (a) => a.footstep(false, undefined, 0.15, 0.5)],
    "step stone sprint": [0.4, (a) => a.footstep(true, undefined, 0.22, 1)], "step earth sprint": [0.4, (a) => a.footstep(false, undefined, 0.22, 1)],
    "step stone crouch": [0.4, (a) => a.footstep(true, undefined, 0.07, 0)],
    "step stone enemy 6 m": [0.4, (a) => a.footstep(true, at(6), 0.3, 1)], "step earth enemy 6 m": [0.4, (a) => a.footstep(false, at(6), 0.3, 1)],
    "step stone enemy 25 m": [0.4, (a) => a.footstep(true, at(25), 0.3, 1)],
    "impact wall 8 m": [0.6, (a) => a.impact(at(8), false)], "impact ground 8 m": [0.6, (a) => a.impact(at(8), true)],
    "whiz 1.2 m": [0.5, (a) => a.whiz({ x: 1.2, y: 0, z: 0 }, 0.57)], "grenade clink 6 m": [0.4, (a) => a.grenadeHit(at(6), 8)],
    "land hard": [0.5, (a) => a.land(1)], "land soft": [0.5, (a) => a.land(0.4)], "jump": [0.4, (a) => a.jump()], "hurt": [0.5, (a) => a.hurt()],
    "slide own": [1.6, (a) => a.slide(true)], "slide enemy 6 m": [1.2, (a) => a.slideAt(at(6))], "dash": [1, (a) => a.dash()],
    "grenade pin": [0.4, (a) => a.grenadePin()], "grenade throw": [0.5, (a) => a.grenadeThrow()], "ui click": [0.3, (a) => a.uiClick()],
  };

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(ang * k), s = Math.sin(ang * k);
        for (let i = k; i < n; i += len) {
          const m = i + len / 2, xr = re[m] * c - im[m] * s, xi = re[m] * s + im[m] * c;
          re[m] = re[i] - xr; im[m] = im[i] - xi; re[i] += xr; im[i] += xi;
        }
      }
    }
  }

  /** BS.1770 K-weighting: how loud the ear takes it to be, which plain RMS overstates for deep bass. */
  function kWeighted(x) {
    const out = new Float32Array(x.length);
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < x.length; i++) {
      const w = x[i] + 1.69065929318241 * a1 - 0.73248077421585 * a2;
      const y = 1.53512485958697 * w - 2.69169618940638 * a1 + 1.19839281085285 * a2;
      a2 = a1; a1 = w;
      const v = y + 1.99004745483398 * b1 - 0.99007225036621 * b2;
      out[i] = v - 2 * b1 + b2;
      b2 = b1; b1 = v;
    }
    return out;
  }

  /** Mean square of the loudest `seconds` of a stereo signal. */
  function loudest(l, r, seconds) {
    const win = Math.round(SR * seconds);
    let run = 0, loud = 0;
    for (let i = 0; i < l.length; i++) {
      run += (l[i] * l[i] + r[i] * r[i]) / 2;
      if (i >= win) run -= (l[i - win] * l[i - win] + r[i - win] * r[i - win]) / 2;
      if (run > loud) loud = run;
    }
    return loud / win;
  }

  /** Energy per band and the spectral centroid (Hz) of `x` from sample `from` for `len` samples. */
  function spectrum(x, from, len) {
    let n = 256;
    while (n < len) n <<= 1;
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < len && from + i < x.length; i++) re[i] = x[from + i];
    fft(re, im);
    const edges = [0, 120, 500, 2000, 8000, 24001], bands = new Array(5).fill(0);
    let total = 0, centroid = 0;
    for (let k = 1; k <= n / 2; k++) {
      const f = (k * SR) / n, e = re[k] * re[k] + im[k] * im[k];
      total += e; centroid += e * f;
      bands[edges.findIndex((edge, i) => f >= edge && f < edges[i + 1])] += e;
    }
    return { bands: bands.map((b) => (total ? (100 * b) / total : 0)), centroid: total > 1e-12 ? centroid / total : 0 };
  }

  async function render(Engine, seconds, play) {
    const ctx = new OfflineAudioContext(2, Math.ceil(SR * (seconds + LEAD)), SR);
    const Real = window.AudioContext, makeComp = ctx.createDynamicsCompressor.bind(ctx);
    let comp = null;
    ctx.createDynamicsCompressor = () => (comp = makeComp());
    window.AudioContext = function () { return ctx; };
    const a = new Engine.AudioEngine();
    a.unlock();
    window.AudioContext = Real;
    a.setListener({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    // An offline context renders in one go: everything after the start is played from a pause in it.
    const cues = new Map();
    const when = (t, f) => { const k = Math.round((LEAD + t) * SR / 128); cues.set(k, [...(cues.get(k) ?? []), f]); };
    let cost = 0;
    when(0, () => play(a, when, ctx));
    let duck = 0;
    const steps = Math.floor((seconds + LEAD) * SR / 128) - 1;
    for (let k = 1; k < steps; k++) {
      if (k % 4 && k !== Math.round(LEAD * SR / 128)) continue;
      ctx.suspend((k * 128) / SR).then(() => {
        const t0 = performance.now();
        for (let j = k; j < k + 4; j++) { const fs = cues.get(j); if (fs) { cues.delete(j); for (const f of fs) f(); } }
        cost += performance.now() - t0;
        if (k * 128 > LEAD * SR) duck = Math.min(duck, comp?.reduction ?? 0);
        ctx.resume();
      });
    }
    const buf = await ctx.startRendering();
    return { l: buf.getChannelData(0), r: buf.getChannelData(1), duck, cost };
  }

  function measure({ l, r, duck, cost }) {
    const x = l.map((v, i) => (v + r[i]) / 2);
    let peak = 0, peakAt = 0, bad = 0;
    for (let i = 0; i < l.length; i++) {
      const v = Math.max(Math.abs(l[i]), Math.abs(r[i]));
      if (!Number.isFinite(v)) bad++;
      if (v > peak) { peak = v; peakAt = i; }
    }
    // The onset is where the level first passes a tenth of the peak; the attack runs from there to nine tenths.
    let start = 0, high = peakAt, last = 0;
    for (let i = 0; i < l.length; i++) if (Math.max(Math.abs(l[i]), Math.abs(r[i])) > peak * 0.1) { start = i; break; }
    for (let i = start; i < l.length; i++) if (Math.max(Math.abs(l[i]), Math.abs(r[i])) > peak * 0.9) { high = i; break; }
    // Tail: until 5 ms windows stay 40 dB under the loudest one.
    const win = 240, levels = [];
    for (let i = 0; i + win <= l.length; i += win) { let e = 0; for (let j = i; j < i + win; j++) e += (l[j] * l[j] + r[j] * r[j]) / 2; levels.push(e / win); }
    const top = Math.max(...levels);
    levels.forEach((e, i) => { if (e > top * 1e-4) last = i; });
    const ms = (s) => Math.round((s / 1000) * SR), all = spectrum(x, 0, x.length);
    return {
      peak, k: loudest(kWeighted(l), kWeighted(r), 0.1), rms: loudest(l, r, 0.05), attack: ((high - start) / SR) * 1000,
      tail: Math.max(0, ((last + 1) * win - start) / SR) * 1000, bands: all.bands, centroid: all.centroid,
      over: [[0, 8], [8, 40], [40, 120], [120, 400]].map(([from, to]) => spectrum(x, start + ms(from), ms(to - from)).centroid), duck, cost, bad,
    };
  }

  /** Mean of several renders: levels averaged as energy, the rest as is. */
  function mean(ms) {
    const avg = (get) => ms.reduce((s, m) => s + get(m), 0) / ms.length;
    return {
      peak: avg((m) => m.peak), k: avg((m) => m.k), rms: avg((m) => m.rms), attack: avg((m) => m.attack), tail: avg((m) => m.tail), centroid: avg((m) => m.centroid),
      bands: ms[0].bands.map((_, i) => avg((m) => m.bands[i])), over: ms[0].over.map((_, i) => avg((m) => m.over[i])),
      duck: Math.min(...ms.map((m) => m.duck)), cost: avg((m) => m.cost), bad: avg((m) => m.bad),
    };
  }

  const W = 620, WAVE = 90, SPEC = 170, ROW = WAVE + SPEC + 22;
  const heat = (v) => { const c = Math.max(0, Math.min(1, v)); return [255 * Math.min(1, c * 1.9), 255 * Math.max(0, Math.min(1, c * 1.9 - 0.75)), 255 * (c < 0.4 ? c * 1.5 : Math.max(0, 0.6 - (c - 0.4) * 2) + Math.max(0, (c - 0.85) * 5))]; };
  /** A waveform over a spectrogram (40 Hz..20 kHz, log; -96..-24 dB). */
  function picture(g, x0, y0, { l, r }, name, scale) {
    const x = l.map((v, i) => (v + r[i]) / 2), from = Math.round((LEAD - 0.02) * SR), n = x.length - from;
    g.fillStyle = "#111"; g.fillRect(x0, y0, W - 6, ROW - 4);
    g.fillStyle = "#7cf";
    for (let c = 0; c < W - 6; c++) {
      let lo = 0, hi = 0;
      for (let i = from + Math.floor((c * n) / (W - 6)); i < from + ((c + 1) * n) / (W - 6); i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; }
      const mid = y0 + WAVE / 2, k = (WAVE / 2 - 2) / scale;
      g.fillRect(x0 + c, mid - hi * k, 1, Math.max(1, (hi - lo) * k));
    }
    const N = 2048, image = g.createImageData(W - 6, SPEC), re = new Float64Array(N), im = new Float64Array(N);
    for (let c = 0; c < W - 6; c++) {
      const mid = from + Math.floor((c * n) / (W - 6));
      for (let i = 0; i < N; i++) { re[i] = (x[mid - N / 2 + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
      fft(re, im);
      for (let row = 0; row < SPEC; row++) {
        const f0 = 40 * 500 ** (1 - (row + 1) / SPEC), f1 = 40 * 500 ** (1 - row / SPEC);
        let e = 0;
        for (let k = Math.floor((f0 * N) / SR); k <= Math.ceil((f1 * N) / SR); k++) e = Math.max(e, re[k] * re[k] + im[k] * im[k]);
        const [cr, cg, cb] = heat((10 * Math.log10(e / (N * N / 16) + 1e-12) + 96) / 72), p = (row * (W - 6) + c) * 4;
        image.data[p] = cr; image.data[p + 1] = cg; image.data[p + 2] = cb; image.data[p + 3] = 255;
      }
    }
    g.putImageData(image, x0, y0 + WAVE);
    g.font = "11px monospace"; g.fillStyle = "#fff"; g.fillText(name, x0 + 4, y0 + 12);
    g.fillStyle = "#8f8";
    for (const f of [100, 1000, 10000]) g.fillText(f >= 1000 ? `${f / 1000}k` : f, x0 + 2, y0 + WAVE + SPEC * (1 - Math.log(f / 40) / Math.log(500)) + 4);
    for (let t = 0; t * SR < n; t += n > SR * 1.2 ? 0.25 : 0.05) g.fillText(t.toFixed(2), x0 + ((t * SR + 0.02 * SR) / n) * (W - 6), y0 + ROW - 8);
  }

  const out = [], pictures = [], match = new RegExp(filter);
  for (const [name, [seconds, play]] of Object.entries(sounds)) {
    if (!match.test(name)) continue;
    const row = { name }, first = [];
    for (const [label, Engine] of [["old", window.OldAudio], ["new", window.NewAudio]]) {
      try {
        const renders = [];
        for (let i = 0; i < runs; i++) renders.push(await render(Engine, seconds, play));
        row[label] = mean(renders.map(measure));
        first.push([label, renders[0], row[label].peak]);
      } catch (e) { row[label] = { error: String(e).slice(0, 160) }; }
    }
    out.push(row);
    if (draw) pictures.push([name, first]);
  }
  const sheets = [];
  for (let i = 0; i < pictures.length; i += 4) {
    const canvas = document.createElement("canvas"), rows = pictures.slice(i, i + 4);
    canvas.width = W * 2; canvas.height = ROW * rows.length;
    const g = canvas.getContext("2d");
    rows.forEach(([name, pair], y) => pair.forEach(([label, sound], x) => picture(g, x * W, y * ROW, sound, `${name} (${label})`, Math.max(0.02, ...pair.map((p) => p[2])))));
    sheets.push(canvas.toDataURL("image/png").split(",")[1]);
  }
  return { rows: out, sheets };
}, { filter, runs, draw: !!outDir });

await browser.close();
if (outDir) {
  mkdirSync(outDir, { recursive: true });
  results.sheets.forEach((s, i) => writeFileSync(path.join(outDir, `sounds-${String(i + 1).padStart(2, "0")}.png`), Buffer.from(s, "base64")));
}
const db = (x) => (x > 1e-12 ? (10 * Math.log10(x)).toFixed(1) : "-inf");
const kilo = (f) => (f / 1000).toFixed(1);
const fmt = (r) => r.error ? r.error : [
  r.peak.toFixed(3), db(r.k).padStart(6), db(r.rms).padStart(6), r.attack.toFixed(1).padStart(6), String(Math.round(r.tail)).padStart(5),
  String(Math.round(r.centroid)).padStart(5), r.over.map(kilo).join(">").padStart(15), r.bands.map((b) => Math.round(b)).join("/").padStart(14),
  r.duck.toFixed(1).padStart(6), r.cost.toFixed(1).padStart(5), r.bad ? "NaN!" : "",
].join(" ");
console.log("peak; K: loudest 100 ms as the ear weighs it (dB); rms: loudest 50 ms (dB); attack 10-90% (ms); tail to -40 dB (ms); spectral centroid (Hz)");
console.log("cen: centroid (kHz) at 0-8, 8-40, 40-120, 120-400 ms; bands: % of energy <120/120-500/500-2k/2k-8k/>8k Hz; duck: deepest compressor pull (dB); js: ms to start it");
console.log("".padEnd(26), "peak      K    rms attack  tail centr             cen          bands   duck    js");
for (const r of results.rows) { if (!process.env.NEW_ONLY) console.log(r.name.padEnd(22), "old", fmt(r.old)); console.log((process.env.NEW_ONLY ? r.name : "").padEnd(22), "new", fmt(r.new)); }
