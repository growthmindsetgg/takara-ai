// Takara AI demo video recorder.
// Records read-only shots of the live app as crisp 1920x1080 / 30 fps H.264 clips, plus an events JSON
// (clicks, focus boxes, typing) the editor uses for zooms and click sounds.
//
//   node video/tools/record.mjs s03_home s05_railway ...     (no args = list shots)
//
// Env:
//   PW_DIR      folder whose node_modules has `playwright` (default: resolve normally)
//   CHROME      Chromium executable (default: newest %LOCALAPPDATA%/ms-playwright/chromium-*/chrome-win64/chrome.exe)
//   FFMPEG      ffmpeg executable (default: video/.venv imageio_ffmpeg binary)
//
// Read-only by design: no wallet, no signing, never clicks "Approve anyway". Only the cursor overlay is
// injected; first-use hint/tour flags are pre-set in localStorage so nothing pops mid-take.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = path.join(ROOT, "video", "clips");
const require = createRequire(process.env.PW_DIR ? path.join(process.env.PW_DIR, "x.js") : import.meta.url);
const { chromium } = require("playwright");

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort() : [];
  for (const d of dirs.reverse()) { const p = path.join(base, d, "chrome-win64", "chrome.exe"); if (fs.existsSync(p)) return p; }
  return undefined; // let Playwright pick
}
const FFMPEG = process.env.FFMPEG || path.join(ROOT, "video", ".venv", "Lib", "site-packages", "imageio_ffmpeg", "binaries", "ffmpeg-win-x86_64-v7.1.exe");

const APP = "https://takara-ai.vercel.app/app?network=mainnet";
const SITE = "https://takara-ai.vercel.app/?network=mainnet";
const DPR = 1.5, VW = 1280, VH = 720;
const S = (v) => Math.round(v * DPR); // CSS px -> 1920x1080 px

// ---------------------------------------------------------------- cursor overlay (init script)
// The cursor is a manual popover so it lives in the browser's top layer: it stays above modal <dialog>s
// (drawers, sheets) as long as it is re-shown after each one opens. The click ripple is its child.
const CURSOR_INIT = () => {
  const ID = "__rec_cursor";
  const st = (window.__recCur = window.__recCur || { x: -100, y: -100 });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22" style="position:absolute;left:0;top:0;overflow:visible"><path d="M3 1.5 L3 18.2 L7.1 14.4 L9.9 20.6 L12.7 19.4 L9.95 13.3 L15.6 13.3 Z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
  let sig = "";
  function ensure() {
    if (!document.body) return null;
    if (!document.getElementById("__rec_style")) {
      const s = document.createElement("style"); s.id = "__rec_style";
      s.textContent = "#__rec_cursor{position:fixed;inset:auto;left:0;top:0;width:22px;height:22px;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;z-index:2147483647;will-change:transform;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35))}#__rec_cursor::backdrop{display:none}@keyframes __recRip{from{transform:translate(-50%,-50%) scale(.25);opacity:1}to{transform:translate(-50%,-50%) scale(1);opacity:0}}.__rec_rip{position:absolute;left:3px;top:1.5px;width:46px;height:46px;border-radius:50%;border:2.5px solid rgba(17,24,22,.35);background:rgba(17,24,22,.08);pointer-events:none;animation:__recRip 420ms ease-out forwards}";
      (document.head || document.documentElement).appendChild(s);
    }
    let el = document.getElementById(ID);
    if (!el) {
      el = document.createElement("div"); el.id = ID; el.innerHTML = svg;
      try { el.setAttribute("popover", "manual"); } catch { /* old browser */ }
      document.documentElement.appendChild(el); sig = "";
    }
    const dl = [...document.querySelectorAll("dialog[open]")];
    const s2 = dl.length + ":" + dl.map((d) => d.id || d.className).join(",");
    const fresh = s2 !== sig || !el.matches(":popover-open");
    if (fresh) { // re-enter the top layer above any newly opened dialog
      try { if (el.matches(":popover-open")) el.hidePopover(); el.showPopover(); } catch { /* not supported */ }
      sig = s2;
    }
    el.style.transform = `translate(${st.x - 3}px, ${st.y - 1.5}px)`;
    let mk = document.getElementById("__rec_mark");
    if (!mk) {
      mk = document.createElement("div"); mk.id = "__rec_mark";
      try { mk.setAttribute("popover", "manual"); } catch { /* old browser */ }
      document.documentElement.appendChild(mk);
    }
    mk.style.cssText = `position:fixed;inset:auto;top:2px;right:2px;left:auto;width:6px;height:4px;margin:0;padding:0;border:0;overflow:hidden;pointer-events:none;z-index:2147483647;background:rgb(${st.m || 0},${st.m || 0},${st.m || 0})`;
    if (fresh || !mk.matches(":popover-open")) { try { if (mk.matches(":popover-open")) mk.hidePopover(); mk.showPopover(); } catch { /* not supported */ } }
    return el;
  }
  window.__recEnsure = ensure;
  window.__recMark = (v) => { st.m = v; ensure(); }; // sync marker: 6x4 px block, top-right, painted out at encode
  addEventListener("mousemove", (e) => { st.x = e.clientX; st.y = e.clientY; ensure(); }, true);
  addEventListener("mousedown", () => {
    const el = ensure(); if (!el) return;
    const r = document.createElement("div"); r.className = "__rec_rip"; el.appendChild(r); setTimeout(() => r.remove(), 460);
  }, true);
  const boot = () => { ensure(); setInterval(ensure, 80); };
  if (document.body) boot(); else addEventListener("DOMContentLoaded", boot);
  addEventListener("hashchange", () => setTimeout(ensure, 0));
};

// pre-set every first-use hint and tour flag as seen (keys from web/index.html "first-run tour" block)
const SEEN_INIT = () => {
  try {
    if (!/takara-ai\.vercel\.app$/.test(location.hostname)) return;
    for (const k of ["alerts", "approve", "ask", "bill", "ledger", "money", "people", "policy", "vendors"]) localStorage.setItem("takara.hint." + k, "1");
    for (const g of ["main", "member", "auditor", "public"]) localStorage.setItem("takara.tour.v2." + g, "1");
    localStorage.setItem("takara.theme", "light");
  } catch { /* storage blocked */ }
};

// ---------------------------------------------------------------- recorder
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
function jpegSize(b) { for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1], len = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc2) return b.readUInt16BE(i + 7) + "x" + b.readUInt16BE(i + 5); i += 2 + len; } return "?"; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Take {
  constructor(page, id) { this.page = page; this.id = id; this.events = []; this.frames = []; this.mouse = { x: VW * 0.62, y: VH * 0.55 }; this.t0 = null; this.extra = {}; }
  now() { return Date.now() / 1000; }
  t() { return +(this.now() - this.t0).toFixed(3); }
  async startScreencast() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), `rec-${this.id}-`));
    this.cdp = await this.page.context().newCDPSession(this.page);
    let n = 0;
    this.cdp.on("Page.screencastFrame", (f) => {
      this.cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      const file = path.join(this.dir, String(n++).padStart(6, "0") + ".jpg");
      fs.writeFileSync(file, Buffer.from(f.data, "base64"));
      this.frames.push({ file, ts: f.metadata.timestamp, w: jpegSize(Buffer.from(f.data, "base64")) });
    });
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
    for (let i = 0; i < 50 && !this.frames.length; i++) await sleep(50);
    await this.nudge(); await sleep(400); await this.nudge(); await sleep(300);
    this.fMark = this.frames.length; // marker exists from here on
  }
  async nudge() { // force a fresh frame: move the cursor 1px and back
    await this.page.mouse.move(this.mouse.x + 1, this.mouse.y); await sleep(40); await this.page.mouse.move(this.mouse.x, this.mouse.y); await sleep(60);
  }
  // Screencast frame timestamps trail the moment an input lands (capture is slow at 1920x1080). Measure that lag:
  // after a quiet spell, move the cursor and see when the first frame shows up. The video timeline is then shifted
  // by the lag so events (node clock) line up with what the frames show.
  async calibrate() {
    const lags = [];
    for (let k = 0; k < 3; k++) {
      let last = this.frames.length, quiet = Date.now();
      for (let i = 0; i < 40; i++) { await sleep(50); if (this.frames.length !== last) { last = this.frames.length; quiet = Date.now(); } if (Date.now() - quiet > 300) break; }
      const n = this.frames.length, tA = this.now();
      await this.page.mouse.move(this.mouse.x + (k % 2 ? 0 : 2), this.mouse.y);
      for (let i = 0; i < 60 && this.frames.length === n; i++) await sleep(10);
      if (this.frames.length > n) lags.push(this.frames[n].ts - tA);
    }
    await this.page.mouse.move(this.mouse.x, this.mouse.y);
    lags.sort((a, b) => a - b);
    this.lag = lags.length ? Math.max(0, Math.min(1.5, lags[Math.floor(lags.length / 2)])) : 0.5;
  }
  async begin(stillMs = 1000) { await this.nudge(); await sleep(150); this.t0 = this.now(); this.mk0 = this.mark(); await sleep(stillMs); }
  async end(holdMs = 1500) { await sleep(holdMs); this.tEnd = this.now(); this.mkE = this.mark(); await this.nudge(); await sleep(3500); await this.cdp.send("Page.stopScreencast").catch(() => {}); await sleep(150); }

  async box(target) {
    if (target && typeof target.x === "number" && typeof target.y === "number" && !target.boundingBox) return { x: target.x - 4, y: target.y - 4, width: 8, height: 8 };
    const loc = typeof target === "string" ? this.page.locator(target).first() : target;
    const b = await loc.boundingBox();
    if (!b) throw new Error(`no box for ${target}`);
    return b;
  }
  sbox(b, pad = 6) { return { x: S(b.x - pad), y: S(b.y - pad), w: S(b.width + 2 * pad), h: S(b.height + 2 * pad) }; }
  // Sync: every event steps a tiny grey marker (8 levels) in the top-right corner. At encode the marker is read
  // back from the frames, so each event gets the time it actually appears on screen (the compositor trails the
  // page by up to a few seconds on a slow machine), then the marker is painted out with delogo.
  mark() { this.mk = (this.mk || 0) + 1; const v = (this.mk % 8) * 36; this.page.evaluate((v) => window.__recMark && window.__recMark(v), v).catch(() => {}); return this.mk; }
  ev(type, extra) { const tn = this.t(); this.events.push({ t: tn, type, ...extra, _tn: tn, _mk: this.mark() }); }

  // smooth eased glide to a point (CSS px)
  async glideTo(x, y, ms) {
    const { x: x0, y: y0 } = this.mouse;
    const d = Math.hypot(x - x0, y - y0);
    const dur = ms ?? Math.min(1100, Math.max(420, 300 + d * 0.9));
    // animate the overlay in-page (rAF) so the glide is smooth whatever the input latency, then land the real mouse
    await this.page.evaluate(({ x0, y0, x, y, dur }) => new Promise((res) => {
      const st = window.__recCur || (window.__recCur = { x: x0, y: y0 });
      const e = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      const t0 = performance.now();
      const f = (now) => { const u = Math.min(1, (now - t0) / dur), k = e(u); st.x = x0 + (x - x0) * k; st.y = y0 + (y - y0) * k; window.__recEnsure && window.__recEnsure(); u < 1 ? requestAnimationFrame(f) : res(); };
      requestAnimationFrame(f);
    }), { x0, y0, x, y, dur });
    await this.page.mouse.move(x, y);
    this.mouse = { x, y };
  }
  async glide(target, { label, ox = 0.5, oy = 0.5, ms, event = "move" } = {}) {
    const b = await this.box(target);
    const x = b.x + b.width * ox, y = b.y + b.height * oy;
    await this.glideTo(x, y, ms);
    if (event) this.ev(event, { x: S(x), y: S(y), box: this.sbox(b), label: label || "" });
    return b;
  }
  async hover(target, label, ms = 650, opts = {}) { const b = await this.glide(target, { label, event: "hover", ...opts }); await sleep(ms); return b; }
  async click(target, label, opts = {}) {
    const b = await this.glide(target, { label, event: null, ...opts });
    await sleep(opts.hoverMs ?? 600);
    this.ev("click", { x: S(this.mouse.x), y: S(this.mouse.y), box: this.sbox(b), label });
    await this.page.mouse.down(); await sleep(70); await this.page.mouse.up();
    return b;
  }
  async focus(target, label, pad = 6) { const b = await this.box(target); this.ev("focus", { x: S(b.x + b.width / 2), y: S(b.y + b.height / 2), box: this.sbox(b, pad), label }); return b; }
  async type(text, label) { this.ev("type_start", { x: S(this.mouse.x), y: S(this.mouse.y), label: label || text }); await this.page.keyboard.type(text, { delay: 55 }); this.ev("type_end", { x: S(this.mouse.x), y: S(this.mouse.y), label: label || text }); }
  async key(k, label) { this.ev("click", { x: S(this.mouse.x), y: S(this.mouse.y), label: label || `key ${k}` }); await this.page.keyboard.press(k); }
  // smooth scroll by `dy` CSS px inside the scrolling element (window by default)
  async scroll(dy, { el = null, ms = 1100, label = "" } = {}) {
    this.ev("scroll", { x: S(this.mouse.x), y: S(this.mouse.y), label: label || `scroll ${dy}` });
    await this.page.evaluate(async ({ dy, el, ms }) => {
      const sc = el ? document.querySelector(el) : (document.scrollingElement || document.documentElement);
      const y0 = sc.scrollTop, t0 = performance.now();
      const e = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      await new Promise((res) => { const f = (now) => { const k = Math.min(1, (now - t0) / ms); sc.scrollTop = y0 + dy * e(k); k < 1 ? requestAnimationFrame(f) : res(); }; requestAnimationFrame(f); });
    }, { dy, el, ms });
    await sleep(120);
  }
  wait(ms) { return sleep(ms); }

  encode() {
    const all = this.frames.filter((f) => f.file);
    const fr = all.filter((f) => f.w === "1920x1080").sort((a, b) => a.ts - b.ts); // drop the odd off-size frame (screencast glitch) instead of upscaling it
    this.dropped = all.length - fr.length;
    if (!fr.length) throw new Error("no frames");
    // read the sync marker from every frame
    const ml = path.join(this.dir, "mark.txt"); fs.writeFileSync(ml, fr.map((f) => "file '" + f.file.split(path.sep).join("/") + "'\n").join(""));
    const raw = execFileSync(FFMPEG, ["-loglevel", "error", "-f", "concat", "-safe", "0", "-i", ml, "-vf", "crop=4:2:1911:5,format=gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 });
    const lvl = fr.map((_, i) => { let sum = 0; for (let k = 0; k < 8; k++) sum += raw[i * 8 + k]; return Math.max(0, Math.min(7, Math.round(sum / 8 / 36))); });
    if (process.env.DEBUG_MARK) console.log("marks", fr.map((f, i) => (i === (this.fMark||0) ? "|" : "") + Math.round([...raw.subarray(i*8, i*8+8)].reduce((a,b)=>a+b,0)/8)).join(" "), "mk0", this.mk0, "mkE", this.mkE);
    const iM = Math.max(0, fr.findIndex((f) => f === all[Math.min(this.fMark || 0, all.length - 1)]));
    const at = {}; let seq = 0, prev = lvl[iM];
    for (let i = iM + 1; i < fr.length; i++) { const d = (lvl[i] - prev + 8) % 8; if (d === 0) continue; if (d > 4) { fr[i].stale = true; continue; } /* d>4: a stale frame, drop it */ for (let k = 0; k < d; k++) at[++seq] = fr[i].ts; prev = lvl[i]; }
    // marks are numbered from 1; the first mark of this take is mk0. seq counts transitions since frame 0.
    const base = this.mk0 - 1 - (this.mkBefore || 0);
    const tsOf = (m) => at[m - base] ?? at[m];
    const nodeT = { [this.mk0]: this.t0, [this.mkE]: this.tEnd }; for (const e of this.events) nodeT[e._mk] = this.t0 + e._tn;
    const lags = Object.keys(nodeT).map(Number).filter((m) => tsOf(m) != null).map((m) => tsOf(m) - nodeT[m]).sort((a, b) => a - b);
    this.lag = lags.length ? lags[Math.floor(lags.length / 2)] : 0;
    this.synced = `${lags.length}/${Object.keys(nodeT).length}`;
    const ft = (m) => tsOf(m) ?? nodeT[m] + this.lag;
    const T0 = ft(this.mk0), TE = Math.max(ft(this.mkE), ...this.events.map((e) => ft(e._mk) + 0.3)) ;
    for (const e of this.events) { e.t = +(ft(e._mk) - T0).toFixed(3); delete e._tn; delete e._mk; }
    if (this.pngAtMk) this.pngAt = ft(this.pngAtMk) - T0 + 0.4;
    const frv = fr.filter((f) => !f.stale); this.stale = fr.length - frv.length;
    let i0 = 0; for (let i = 0; i < frv.length; i++) if (frv[i].ts <= T0) i0 = i;
    const use = frv.slice(i0).filter((f) => f.ts <= TE);
    const dur = TE - T0;
    let list = "";
    for (let i = 0; i < use.length; i++) {
      const a = Math.max(use[i].ts, T0) - T0;
      const b = (i + 1 < use.length ? Math.max(use[i + 1].ts, T0) : TE) - T0;
      const d = Math.max(0, b - a);
      if (d <= 0 && i + 1 < use.length) continue;
      list += `file '${use[i].file.replace(/\\/g, "/")}'\nduration ${d.toFixed(4)}\n`;
    }
    list += `file '${use[use.length - 1].file.replace(/\\/g, "/")}'\n`;
    const lf = path.join(this.dir, "list.txt"); fs.writeFileSync(lf, list);
    const mp4 = path.join(OUT, `${this.id}.mp4`);
    execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lf, "-vf", "delogo=x=1905:y=1:w=14:h=11,fps=30,scale=1920:1080:flags=lanczos:in_range=pc:out_range=tv,format=yuv420p,setsar=1",
      "-t", dur.toFixed(3), "-c:v", "libx264", "-preset", "slow", "-crf", "14", "-pix_fmt", "yuv420p", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-r", "30", "-movflags", "+faststart", mp4]);
    const pngT = this.pngAt != null ? this.pngAt : dur / 2;
    execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-ss", pngT.toFixed(3), "-i", mp4, "-frames:v", "1", path.join(OUT, `${this.id}.png`)]);
    const json = { id: this.id, duration: +dur.toFixed(3), ...this.extra, events: this.events };
    fs.writeFileSync(path.join(OUT, `${this.id}.json`), JSON.stringify(json, null, 2));
    const widths = [...new Set(use.map((f) => f.w))];
    fs.rmSync(this.dir, { recursive: true, force: true });
    return { mp4, dur, frames: use.length, widths, dropped: this.dropped, lag: this.lag, synced: this.synced, stale: this.stale };
  }
}

// ---------------------------------------------------------------- page helpers
async function newContext(browser) {
  const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, colorScheme: "light", locale: "en-US", reducedMotion: "no-preference" });
  await ctx.addInitScript(SEEN_INIT);
  await ctx.addInitScript(CURSOR_INIT);
  return ctx;
}
async function settle(page, ms = 1200) {
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .sk, .skel'), null, { timeout: 15000 }).catch(() => {});
  await sleep(ms);
}
async function openApp(page, hash = "/overview", lens = "owner") {
  await page.goto(`${APP}#${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => /Live from NEAR mainnet/.test(document.body.innerText), null, { timeout: 30000 });
  const sel = page.locator('select[data-tour="lens"]').first();
  if (lens && (await sel.inputValue().catch(() => lens)) !== lens) { await sel.selectOption(lens); await sleep(800); if (hash) await page.evaluate((h) => { location.hash = h; }, hash); }
  await settle(page);
}
const txt = (page, re, scope = "body") => page.locator(scope).getByText(re).first();

// ---------------------------------------------------------------- shots
const SHOTS = {
  async s03_home(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin();
    await r.hover(txt(p, /1 bill is waiting for a Signer/), "Banto: 1 bill waiting for a Signer", 500, { ox: 0.15 });
    await r.glide(p.locator(".say.greet .greet-n").first(), { label: "Banto line", ox: 0.85, oy: 0.8, event: null, ms: 1300 });
    await r.focus(p.locator(".say.greet .greet-n").first(), "1 bill waiting for a Signer's approval, 0.825 USDC short");
    await r.wait(900);
    const free = p.locator("text=Free to spend").first();
    await r.hover(free, "Free to spend", 300);
    await r.focus(p.getByText(/^0\.075/).first().locator("xpath=.."), "Free to spend 0.075 USDC", 10);
    await r.wait(900);
    await r.hover(txt(p, /set aside for 4 bills/), "0.805 USDC set aside for 4 bills", 300);
    await r.focus(txt(p, /set aside for 4 bills/), "0.805 USDC set aside for 4 bills");
    await r.wait(700);
    const strip = txt(p, /^Payroll 0\.60$/);
    await r.hover(strip, "Envelope strip: Payroll 0.60", 700, { ox: 0.3 });
    const sb = await r.box(strip); const right = await r.box(txt(p, /set aside for 4 bills/));
    r.pngAtMk = r.mk;
    await r.glideTo(sb.x + sb.width + 140, sb.y + sb.height / 2, 1400);
    await r.wait(700);
    await r.hover(txt(p, /^Runway$/).locator("xpath=.."), "Runway 34 days", 300, { oy: 0.55 });
    await r.focus(txt(p, /^Runway$/).locator("xpath=.."), "Runway 34 days, above your 7-day floor");
    await r.wait(900);
    const caught = p.locator('a[href="#/reports?filter=caught"]').first();
    await r.hover(caught, "Caught for you 5", 300, { ox: 0.3 });
    await r.focus(caught, "Caught for you 5");
    await r.end(1500);
    void right;
  },

  async s05_railway(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(900);
    await r.click(p.locator('aside a[href="#/vendors"], nav a[href="#/vendors"]').first(), "Sidebar: Vendors", { ox: 0.3 });
    await settle(p, 700);
    await r.hover(p.locator('a[href="#/vendors/railway"]').first(), "Railway row", 350);
    await r.click(p.locator('a[href="#/vendors/railway"]').first(), "Railway", { hoverMs: 250 });
    await settle(p, 800);
    const d = p.locator("dialog#drawer");
    await dump(p, "s05 after Railway");
    await r.hover(d.getByText("Cooling off", { exact: true }).first(), "Status: Cooling off", 250);
    await r.focus(d.getByText("Cooling off", { exact: true }).first(), "Status: Cooling off");
    await r.wait(700);
    const prev = d.getByText("Previous destination", { exact: true }).first().locator("xpath=..");
    const next = d.getByText("New destination, cooling off", { exact: true }).first().locator("xpath=..");
    await r.hover(prev, "Registered: payroll.takara-ai-hq.near", 300, { ox: 0.4, oy: 0.6 });
    await r.focus(prev, "Previous (registered) destination: payroll.takara-ai-hq.near");
    await r.wait(900);
    await r.hover(next, "Requested: railway-new-bank.takara-ai-hq.near", 300, { ox: 0.45, oy: 0.6 });
    await r.focus(next, "New destination, cooling off: railway-new-bank.takara-ai-hq.near");
    r.pngAtMk = r.mk;
    await r.wait(1100);
    const dec = d.getByText(/Approved, in cooling-off. Decided by Signer/).first();
    await r.hover(dec, "Approved, in cooling-off. Decided by Signer", 300, { ox: 0.7, oy: 0.3 });
    await r.focus(dec, "Approved, in cooling-off. Decided by Signer (signer.takara-ai-hq.near)");
    await r.wait(800);
    await r.end(1500);
  },

  async s06_approvals(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(900);
    await r.click(p.locator('aside a[href="#/approvals"], nav a[href="#/approvals"]').first(), "Sidebar: Approvals", { ox: 0.3 });
    await settle(p, 600);
    const needs = p.locator("main").getByText(/^Needs you/).first();
    await r.focus(needs, "Needs you 1");
    const card = p.locator(".qsec .ap").first();
    const amt = card.getByText(/^0\.90/).first();
    await r.hover(card.getByText("Bigagency", { exact: true }).first(), "Bigagency 0.90 USDC card", 400);
    await r.focus(card.getByText("Bigagency", { exact: true }).first().locator("xpath=.."), "Bigagency, 0.90 USDC");
    void amt;
    await r.wait(500);
    const short = p.locator("main").getByText(/Approving now would leave you/).first();
    await r.hover(short, "Approving now would leave you 0.825 USDC short. Add funds first.", 300, { ox: 0.55 });
    await r.focus(short, "Approving now would leave you 0.825 USDC short. Add funds first.");
    await r.wait(1300);
    const rej = card.getByRole("button", { name: /^Reject/ }).first();
    const btns = rej.locator("xpath=..");
    await r.focus(btns, "Add funds / Approve anyway / Reject", 8);
    await r.hover(rej, "Reject (hover only)", 300);
    await r.focus(rej, "Reject button");
    r.pngAtMk = r.mk;
    await r.wait(900);
    await r.end(1500);
  },

  async s06b_reject_chooser(r) {
    const p = r.page;
    await openApp(p, "/approvals");
    await r.startScreencast(); await r.begin(900);
    const card = p.locator(".qsec .ap").first();
    const rej = card.getByRole("button", { name: /^Reject/ }).first();
    if (!/^Reject/.test((await rej.innerText()).trim())) throw new Error("Reject button not found");
    await r.click(rej, "Reject (Bigagency)");
    await r.wait(900);
    await dump(p, "s06b presheet");
    const pre = p.locator("dialog[open]").last();
    const lead = pre.locator("p", { hasText: /Approvals need/ }).first();
    await r.focus(lead, "Approvals need the Signer on NEAR…");
    await r.wait(1200);
    await r.click(pre.getByRole("button", { name: /Choose wallet/ }).first(), "Choose wallet");
    await r.wait(1500);
    await dump(p, "s06b chooser");
    // the chooser renders in its own frame: drive it by position (CSS px, measured on the live app); never the "···" gear
    if (!(await chooserOpen(p))) throw new Error("wallet chooser did not open");
    await r.wait(300);
    for (const [w, x, y] of CHOOSER_ROWS) { await r.glideTo(x, y, 480); r.ev("hover", { x: S(x), y: S(y), box: { x: S(450), y: S(y - 34), w: S(380), h: S(68) }, label: w }); await r.wait(260); }
    r.ev("focus", { x: S(640), y: S(360), box: { x: S(426), y: S(167), w: S(428), h: S(385) }, label: "Wallet chooser: Meteor, MyNearWallet, Intear, NEAR CLI" });
    r.pngAtMk = r.mk;
    await r.glideTo(700, 610, 600);
    await r.wait(2000);
    await r.key("Escape", "Close chooser (Escape)");
    await r.wait(700);
    if (await chooserOpen(p).then((f) => f && f !== p.mainFrame() ? f : null).catch(() => null)) { await r.click({ x: 1100, y: 640 }, "Close chooser (click outside)"); await r.wait(700); }
    if (await p.locator("dialog[open]").count()) { await r.key("Escape", "Close sheet (Escape)"); await r.wait(600); }
    await r.end(1500);
  },
};

// locate visible text/role in whichever frame has it (wallet UI lives in its own frame)
async function inAnyFrame(p, make, tries = 40) {
  for (let i = 0; i < tries; i++) {
    for (const f of p.frames()) { const l = make(f).first(); if ((await l.count().catch(() => 0)) && (await l.isVisible().catch(() => false))) return l; }
    await sleep(250);
  }
  throw new Error("not found in any frame");
}
// w01_reject: the one on-chain Reject (Signer via the NEAR CLI connector). This page never holds a key: the
// director's runner signs with the NEAR CLI once video/raw/w01_ready.flag appears and writes the hash back.
SHOTS.w01_reject = async (r) => {
  const p = r.page, DRY = !!process.env.DRY;
  const snap = async (n) => { if (process.env.DUMP) await p.screenshot({ path: path.join(os.tmpdir(), `w01-${n}.png`) }); };
  await openApp(p, "/approvals");
  await r.startScreencast(); await r.begin(900);
  const card = p.locator(".qsec .ap").first();
  const rej = card.getByRole("button", { name: /^Reject/ }).first();
  if (!/^Reject/.test((await rej.innerText()).trim())) throw new Error("Reject button not found");
  await r.hover(rej, "Reject (Bigagency)", 300);
  await r.click(rej, "Reject (Bigagency)", { hoverMs: 250 });
  await r.wait(900); await snap(1);
  await r.click(p.locator("dialog[open]").last().getByRole("button", { name: /Choose wallet/ }).first(), "Choose wallet");
  await r.wait(1200);
  if (!(await chooserOpen(p))) throw new Error("wallet chooser did not open");
  await snap(2);
  await r.click(await inAnyFrame(p, (f) => f.getByText("NEAR CLI", { exact: true })), "NEAR CLI");
  await r.wait(1200); await snap(3);
  const acct = await inAnyFrame(p, (f) => f.locator("input:visible"));
  await r.click(acct, "Account ID field", { hoverMs: 250 });
  await r.type("signer.takara-ai-hq.near", "signer.takara-ai-hq.near");
  await r.wait(400); await snap(4);
  await r.click(await inAnyFrame(p, (f) => f.getByRole("button", { name: /^Next/ })), "Next");
  await r.wait(1200); await snap(5);
  await r.click(await inAnyFrame(p, (f) => f.getByRole("button", { name: /^Continue/ })), "Continue (Keychain)");
  await r.wait(2000); await snap(6);
  const reason = await inAnyFrame(p, (f) => f.locator("textarea:visible, input[type=text]:visible"));
  await r.click(reason, "Reason field", { hoverMs: 250 });
  await r.type("Unknown agency, call us first", "Unknown agency, call us first");
  await r.wait(400); await snap(7);
  await r.click(await inAnyFrame(p, (f) => f.getByRole("button", { name: /^Continue$/ })), "Continue");
  await r.wait(1200); await snap(8);
  const about = await inAnyFrame(p, (f) => f.getByText(/about to call/));
  await r.focus(about, "close_commitment on treasury.takara-ai-hq.near as signer.takara-ai-hq.near · 30 Tgas, no deposit");
  await r.wait(2500);
  await r.click(await inAnyFrame(p, (f) => f.getByRole("button", { name: /Continue in wallet/ })), "Continue in wallet");
  await r.wait(1500); await snap(9);
  const cmd = await inAnyFrame(p, (f) => f.locator("pre:visible, code:visible"));
  await r.focus(cmd, "near CLI command (Sign transaction)");
  r.pngAtMk = r.mk;
  await r.wait(3000);
  await dump(p, "w01 sign");
  if (DRY) { await r.end(500); return; }
  const raw = path.join(ROOT, "video", "raw"); fs.mkdirSync(raw, { recursive: true });
  const hf = path.join(raw, "w01_hash.txt");
  fs.writeFileSync(path.join(raw, "w01_ready.flag"), new Date().toISOString() + "\n");
  console.log("w01: ready flag written", new Date().toISOString());
  r.ev("wait_start", { x: S(r.mouse.x), y: S(r.mouse.y), label: "waiting for the runner to sign with NEAR CLI" });
  let hash = "";
  for (let i = 0; i < 900; i++) { if (fs.existsSync(hf)) { hash = fs.readFileSync(hf, "utf8").trim(); if (hash) break; } await sleep(1000); }
  r.ev("wait_end", { x: S(r.mouse.x), y: S(r.mouse.y), label: "hash received" });
  if (!hash || /^ERROR/m.test(hash)) { console.log("w01: runner reported", hash || "(timeout)"); r.extra.aborted = hash || "timeout"; await r.end(500); return; }
  hash = hash.split(/\s+/)[0]; r.extra.reject_tx = hash; console.log("w01: hash", hash);
  const paste = await inAnyFrame(p, (f) => f.getByPlaceholder(/Paste transaction hash/));
  await r.click(paste, "Paste transaction hash field", { hoverMs: 250 });
  await r.type(hash, "transaction hash");
  await r.wait(400);
  await r.click(await inAnyFrame(p, (f) => f.getByRole("button", { name: /^Verify/ })), "Verify");
  const closed = await inAnyFrame(p, (f) => f.getByText(/Bill closed/), 120);
  await r.wait(300);
  await r.focus(closed, "Bill closed. (with transaction link)");
  r.pngAtMk = r.mk;
  await r.wait(3000);
  await dump(p, "w01 closed");
  const nz = p.locator("main").getByText(/^Needs you/).first();
  if (await nz.isVisible().catch(() => false)) { await r.focus(nz, "Needs you 0"); }
  await r.end(2000);
};

const CHOOSER_ROWS = [["Meteor Wallet", 560, 283], ["MyNearWallet", 560, 355], ["Intear Wallet", 556, 427], ["NEAR CLI", 545, 499]];
async function chooserOpen(p) {
  for (let i = 0; i < 20; i++) {
    for (const f of p.frames()) { const t = await f.evaluate(() => document.body ? document.body.innerText : "").catch(() => ""); if (/Select wallet/.test(t) && /NEAR CLI/.test(t)) return f; }
    await sleep(250);
  }
  return null;
}
// the wallet chooser may be a <dialog>, a shadow-DOM modal, or a plain overlay: find the element listing the wallets
async function chooserRoot(p) {
  const cands = [p.locator("dialog[open]").last(), p.locator('[role="dialog"]').last(), p.locator("body")];
  for (const c of cands) if ((await c.count()) && /MyNearWallet/.test(await c.innerText().catch(() => ""))) return c;
  return p.locator("body");
}

async function dump(p, tag) {
  if (!process.env.DUMP) return;
  const t = await p.evaluate(() => { const d = [...document.querySelectorAll("dialog[open], #drawer, [role=dialog]")].find((e) => e.innerText.trim()); return d ? `[${d.tagName}#${d.id}.${d.className}]\n` + d.innerText : "(no dialog)\n" + (document.querySelector("main") || document.body).innerText.slice(0, 1500); });
  console.log(`---- ${tag}\n${t.slice(0, 3000)}`);
  await p.screenshot({ path: path.join(os.tmpdir(), `dump-${tag.replace(/\W+/g, "_")}.png`) });
}

// ---------------------------------------------------------------- main
async function run(ids) {
  const browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: [`--force-device-scale-factor=${DPR}`, `--window-size=${VW},${VH}`, "--hide-scrollbars", "--enable-gpu", "--use-angle=d3d11", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling", "--force-color-profile=srgb", "--disable-notifications", "--font-render-hinting=none"] });
  try {
    for (const id of ids) {
      if (!SHOTS[id]) { console.log(`unknown shot ${id}`); continue; }
      const ctx = await newContext(browser);
      const page = await ctx.newPage();
      const take = new Take(page, id);
      try {
        await SHOTS[id](take);
        const res = take.encode();
        console.log(`${id}: ${res.dur.toFixed(2)}s, ${res.frames} frames (dropped ${res.dropped} off-size, lag ${(res.lag||0).toFixed(2)}s, synced ${res.synced}, stale ${res.stale}), sizes ${res.widths.join(",")} -> ${res.mp4}`);
      } catch (e) { console.log(`${id}: FAILED ${e.message}`); }
      await ctx.close();
    }
  } finally { await browser.close(); }
}
const ids = process.argv.slice(2);
if (!ids.length) console.log("shots:", Object.keys(SHOTS).join(" ")); else await run(ids);
