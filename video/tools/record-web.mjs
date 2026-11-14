// Takara AI demo video recorder (record-web: terminal, product page and batch-2 app shots; copy of record.mjs with its own SHOTS table).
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

// ---------------------------------------------------------------- shots (record-web: terminal replay + product page)
const TERM = "file:///C:/Near%20Product%20-%20Takara/video/terminal/refusal.html";
const PRODUCT = "https://takara-ai.vercel.app/";

// line box of a span in the terminal <pre>: from the pre's content-left to the end of that text line
async function termLineBox(p, sel, idx) {
  return p.evaluate(({ sel, idx }) => {
    const sp = document.querySelectorAll(sel)[idx]; if (!sp) return null;
    const pre = sp.closest("pre"), pr = pre.getBoundingClientRect(), cs = getComputedStyle(pre);
    const r = document.createRange(); r.setStartBefore(sp);
    let n = sp.nextSibling, end = null;
    while (n) { if (n.nodeType === 3) { const k = n.data.indexOf("\n"); if (k >= 0) { end = [n, k]; break; } } n = n.nextSibling; }
    if (end) r.setEnd(end[0], end[1]); else r.setEndAfter(sp);
    const rects = [...r.getClientRects()].filter((q) => q.width > 0);
    const sb = sp.getBoundingClientRect();
    const right = Math.max(sb.right, ...rects.filter((q) => Math.abs(q.top - sb.top) < 4).map((q) => q.right));
    const left = pr.left + parseFloat(cs.paddingLeft);
    return { x: left, y: sb.top, width: right - left, height: sb.height, text: sp.closest("pre").innerText.split("\n").find((l) => l.includes(sp.textContent.trim())) || sp.textContent };
  }, { sel, idx });
}

async function openProduct(p) {
  await p.goto(PRODUCT, { waitUntil: "domcontentloaded" });
  await settle(p, 800);
  // close the site-wide notice bar (read-only UI, before the take starts)
  const x = p.locator("#demo-x");
  if (await x.isVisible().catch(() => false)) { await x.click(); await sleep(300); }
}

const SHOTS = {
  async s00_terminal(r) {
    const p = r.page;
    await p.goto(TERM, { waitUntil: "load" });
    await p.waitForFunction(() => window.__done === true, null, { timeout: 20000 });
    // no visible cursor: keep the overlay (it drives frame calibration) but make it practically invisible
    await p.addStyleTag({ content: "#__rec_cursor{opacity:.004!important;filter:none!important}.__rec_rip{display:none!important}" });
    r.mouse = { x: 30, y: 20 };
    await p.mouse.move(30, 20);
    // reset to the empty prompt, then replay the same script from the start once the take begins
    await p.evaluate(() => { window.__done = false; typed = ""; draw(); });
    await r.startScreencast(); await r.begin(1200);
    await p.evaluate(() => {
      const src = [...document.scripts].map((s) => s.textContent).join("\n");
      const i = src.indexOf("(async()=>{");
      typed = ""; window.__done = false;
      (0, eval)(src.slice(i));
    });
    let nr = 0, nk = 0;
    while (true) {
      const st = await p.evaluate(() => ({ r: document.querySelectorAll("span.r").length, k: [...document.querySelectorAll("span.k")].map((e) => e.textContent), done: window.__done === true }));
      if (nk === 0 && st.k.includes("propose_policy")) {
        nk = 1; const b = await termLineBox(p, "span.k", st.k.indexOf("propose_policy"));
        if (b) r.ev("focus", { x: S(b.x + b.width / 2), y: S(b.y + b.height / 2), box: r.sbox(b, 6), label: "call propose_policy: the agent tries to rewrite its own spending policy" });
      }
      while (nr < st.r) {
        const b = await termLineBox(p, "span.r", nr);
        if (b) r.ev("focus", { x: S(b.x + b.width / 2), y: S(b.y + b.height / 2), box: r.sbox(b, 6), label: b.text.replace(/\s+/g, " ").trim() });
        nr++;
        if (nr === 1) r.pngAt = r.t() + 0.4;
      }
      if (st.done) break;
      await sleep(40);
    }
    r.pngAt = r.t() + 0.8; // final frame: both refusals on screen
    await r.end(1500);
  },

  async s12_hero(r) {
    const p = r.page;
    await openProduct(p);
    await p.evaluate(() => window.scrollTo(0, 0));
    r.mouse = { x: 1150, y: 560 }; await p.mouse.move(r.mouse.x, r.mouse.y);
    await r.startScreencast(); await r.begin(1000);
    // restart the hero strip so it plays from its first frame inside the take (same as the page's Replay button)
    await p.evaluate(() => document.getElementById("replay").click());
    const h1 = p.locator("h1").first();
    await r.focus(h1, "Never spend tomorrow’s payroll on today’s expenses.", 10);
    await r.wait(1600);
    await r.hover(h1, "Headline", 900, { ox: 0.78, oy: 0.75, ms: 1200 });
    await r.glideTo(1180, 600, 1300);
    r.pngAt = r.t() + 1.0;
    await r.wait(4200);
    await r.end(1500);
  },

  async s13_proof(r) {
    const p = r.page;
    await openProduct(p);
    // start at the mainnet checks heading: the testnet panel above it must never be on screen
    const navH = await p.evaluate(() => document.getElementById("nav").getBoundingClientRect().height);
    await p.evaluate((navH) => { const h = document.getElementById("h-checks"); window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - navH - 18); }, navH);
    await sleep(900);
    r.mouse = { x: 1120, y: 420 }; await p.mouse.move(r.mouse.x, r.mouse.y);
    await r.startScreencast(); await r.begin(1000);
    await r.focus(p.locator("#runmeta"), "NEAR mainnet · 10 of 10 pass · 47 of 47 assertions", 8);
    await r.wait(1200);
    const c5 = p.locator("#chk-5 summary"), c8 = p.locator("#chk-8 summary");
    await r.hover(c5, "Check 5: a changed payout address freezes payment, and the agent can’t unfreeze it", 300, { ox: 0.55 });
    await r.focus(c5, "Check 5: a changed payout address freezes payment, and the agent can’t unfreeze it", 6);
    r.pngAt = r.t() + 0.5;
    await r.wait(1500);
    // bring check 8 to the middle of the view (smooth), never scrolling up into the testnet panel
    const dy = await p.evaluate(() => { const b = document.querySelector("#chk-8 summary").getBoundingClientRect(); return Math.max(0, Math.round(b.top - innerHeight * 0.45)); });
    if (dy > 0) await r.scroll(dy, { ms: 1200, label: "scroll to check 8" });
    await r.hover(c8, "Check 8: the owner recovers funds with the agent offline, and the agent can’t withdraw", 300, { ox: 0.55 });
    await r.focus(c8, "Check 8: the owner recovers funds with the agent offline, and the agent can’t withdraw", 6);
    await r.wait(1600);
    await r.end(1500);
  },
};


// ---------------------------------------------------------------- in-app shots (batch 2)
// smallest visible element under `scope` whose innerText contains every string in `must`
async function minBox(p, must, scope = "body") {
  return p.evaluate(({ must, scope }) => {
    let best = null;
    for (const root of document.querySelectorAll(scope)) for (const e of root.querySelectorAll("*")) {
      const t = e.innerText || ""; if (!must.every((m) => t.includes(m))) continue;
      const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
      const a = r.width * r.height; if (!best || a < best.a) best = { a, x: r.x, y: r.y, width: r.width, height: r.height };
    }
    return best;
  }, { must, scope });
}
async function focusBox(r, b, label, pad = 6) { r.ev("focus", { x: S(b.x + b.width / 2), y: S(b.y + b.height / 2), box: r.sbox(b, pad), label }); }
async function hoverBox(r, b, label, ms = 500, ox = 0.5, oy = 0.5) { await r.glideTo(b.x + b.width * ox, b.y + b.height * oy); r.ev("hover", { x: S(r.mouse.x), y: S(r.mouse.y), box: r.sbox(b), label }); await sleep(ms); }
async function smoothIntoView(p, loc) { await loc.evaluate((e) => e.scrollIntoView({ behavior: "smooth", block: "center" })); await sleep(900); }

Object.assign(SHOTS, {
  async s07_caught(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(1000);
    const caught = p.locator('a[href="#/reports?filter=caught"]').first();
    await r.click(caught, "Caught for you 5", { ox: 0.3 });
    await settle(p, 900);
    const list = await minBox(p, ["Business catches", "Caught for you"], "main");
    if (list) { await hoverBox(r, list, "Caught breakdown", 300, 0.3, 0.4); await focusBox(r, list, "Caught breakdown: payout changes frozen 1, hidden instructions 2, duplicates 1, reserve breaches 1 = 5", 8); }
    await r.wait(1500);
    const row = p.locator("main").getByText(/^Blocked: paying Ana/).first();
    await smoothIntoView(p, row);
    await r.hover(row, "Blocked: paying Ana 0.40 USDC row", 300, { ox: 0.35 });
    await r.focus(row, "Blocked: paying Ana 0.40 USDC would break money reserved for Payroll run and Railway.", 4);
    r.pngAtMk = r.mk;
    await r.wait(1300);
    await r.click(row, "Open: Blocked: paying Ana", { hoverMs: 200, ox: 0.35 });
    await settle(p, 700);
    const d = p.locator("dialog#drawer");
    const ds = d.getByText(/^Blocked: paying Ana/).first();
    if (await ds.count()) {
      await smoothIntoView(p, ds);
      await r.hover(ds, "Refusal in the bill's activity", 300, { ox: 0.4 });
      await r.focus(ds, "Blocked: paying Ana 0.40 USDC would break money reserved for Payroll run and Railway.", 4);
      await r.wait(1300);
    }
    await r.end(1500);
  },

  async s08_ask(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(1000);
    await r.key("Control+k", "Ctrl K: Ask Banto");
    await r.wait(700);
    const inp = p.locator("#q-dock");
    await r.click(inp, "Question box", { hoverMs: 250, ox: 0.3 });
    await r.type("Why was the 0.40 payment blocked?", "Why was the 0.40 payment blocked?");
    await r.wait(250);
    await r.key("Enter", "Ask (Enter)");
    await p.waitForFunction(() => document.querySelectorAll("#dock .msg.a").length >= 2, null, { timeout: 30000 });
    await r.wait(500);
    const ans = p.locator("#dock .msg.a").last();
    await r.glide(ans, { label: "Banto's answer", ox: 0.8, oy: 0.9, event: "hover", ms: 900 });
    await r.focus(ans, "Banto: blocked because it would break money reserved for Payroll run and Railway; went through later after a top-up", 6);
    r.answer = (await ans.innerText()).trim();
    r.pngAtMk = r.mk;
    await r.wait(3000);
    await r.end(1500);
  },

  async s09_ana(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(1000);
    const sel = p.locator('select[data-tour="lens"]').first();
    await r.click(sel, "Viewing as", { ox: 0.4 });
    await sel.selectOption({ label: "Member · Ana" });
    r.ev("click", { x: S(r.mouse.x), y: S(r.mouse.y), box: r.sbox(await r.box(sel)), label: "Viewing as: Member · Ana" });
    await settle(p, 600);
    const alerts = p.locator('aside a[href="#/alerts"], nav a[href="#/alerts"]').filter({ visible: true }).first();
    await r.click(alerts, "Ana's sidebar: Alerts", { ox: 0.3 });
    await settle(p, 700);
    const held = p.locator("main").getByText(/^Held: your reimbursement/).filter({ visible: true }).first();
    const paid = p.locator("main").getByText(/^Paid: your reimbursement/).filter({ visible: true }).first();
    await r.hover(held, "Held row", 300, { ox: 0.4 });
    await r.focus(held, "Held: your reimbursement of 0.40 USDC. Paying it then would have used money already set aside for other bills.", 4);
    await r.wait(1400);
    await r.hover(paid, "Paid row", 300, { ox: 0.45 });
    await r.focus(paid, "Paid: your reimbursement of 0.40 USDC. Receipt saved.", 4);
    r.pngAtMk = r.mk;
    await r.wait(900);
    const tx = p.locator("main li.al").first().getByText("View transaction").first();
    if (await tx.count()) { await r.hover(tx, "View transaction (Paid 0.40 USDC)", 300); await r.focus(tx, "View transaction link for the 0.40 USDC payment", 4); }
    await r.wait(900);
    await r.end(1500);
  },

  async s10_howcalc(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(1000);
    const how = p.locator("main").getByText("How is this calculated?").first();
    await r.click(how, "How is this calculated?", { ox: 0.4 });
    await r.wait(700);
    const eq = await minBox(p, ["in treasury", "set aside", "free to spend"], "main");
    const dy = eq ? Math.max(0, Math.round(eq.y - 110)) : 300;
    await r.scroll(dy, { ms: 1100, label: "scroll to the equation" });
    const eq2 = await minBox(p, ["in treasury", "set aside", "free to spend"], "main");
    if (eq2) { await hoverBox(r, eq2, "Equation", 300, 0.5, 0.5); await focusBox(r, eq2, "0.88 in treasury − 0.805 set aside = 0.075 free to spend USDC", 8); }
    r.pngAtMk = r.mk;
    await r.wait(1500);
    const q = p.locator("main").getByText("treasury_balance - settled_outflow - reserved", { exact: true }).first();
    await r.hover(q, "Free to spend query", 300, { ox: 0.4 });
    await r.focus(q, "Free to spend = treasury_balance - settled_outflow - reserved", 4);
    await r.wait(1300);
    const rq = p.locator("main").getByText("(treasury_balance - settled_outflow) / daily_recurring_burn", { exact: true }).first();
    if (await rq.count()) {
      const rb = await r.box(rq); if (rb.y + rb.height > VH - 20) await r.scroll(Math.round(rb.y + rb.height - VH + 120), { ms: 800, label: "scroll to Runway" });
      const rr = await minBox(p, ["Runway", "34 days", "daily_recurring_burn"], "main");
      if (rr) { await hoverBox(r, rr, "Runway 34 days", 300, 0.4, 0.5); await focusBox(r, rr, "Runway 34 days = (treasury_balance - settled_outflow) / daily_recurring_burn", 6); }
    }
    await r.wait(1200);
    await r.end(1500);
  },


  async s15_closed(r) {
    const p = r.page;
    await openApp(p, "/overview");
    r.greet = (await p.locator(".say.greet").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    await r.startScreencast(); await r.begin(1000);
    const g = p.locator(".say.greet").filter({ visible: true }).first();
    if (await g.count()) { await r.focus(g, "Banto: " + r.greet, 6); await r.wait(1300); }
    await r.click(p.locator('aside a[href="#/approvals"], nav a[href="#/approvals"]').filter({ visible: true }).first(), "Sidebar: Approvals", { ox: 0.3 });
    await settle(p, 600);
    r.apprText = (await p.locator("main").innerText()).slice(0, 400).replace(/\s+/g, " ");
    const q = await minBox(p, ["Safety wait", "Banto is checking"], "main");
    const top = p.locator("main").getByText(/^Safety wait/).filter({ visible: true }).first();
    if (q) { await hoverBox(r, { x: q.x, y: q.y, width: q.width, height: Math.min(q.height, 300) }, "Approvals queue", 300, 0.5, 0.15); }
    await r.focus(top, "Approvals: no 'Needs you' section any more (Bigagency closed); Safety wait 1, Banto is checking 2", 8);
    r.pngAtMk = r.mk;
    await r.wait(1800);
    await r.end(1500);
  },
  async s04_policy(r) {
    const p = r.page;
    await openApp(p, "/overview");
    await r.startScreencast(); await r.begin(1000);
    let pol = p.locator('aside a[href="#/policy"]').filter({ visible: true }).first();
    if (!(await pol.isVisible().catch(() => false))) { await r.click(p.locator("aside").getByText("More", { exact: true }).filter({ visible: true }).first(), "Sidebar: More", { ox: 0.3 }); await r.wait(500); }
    pol = p.locator('aside a[href="#/policy"]').filter({ visible: true }).first();
    await r.click(pol, "Sidebar: Policy", { ox: 0.3 });
    await settle(p, 700);
    const lim = await minBox(p, ["Auto-pay limit", "Minimum runway", "Wait after a payout change"], "main");
    if (lim) { await hoverBox(r, lim, "Signed limits", 300, 0.6, 0.3); await focusBox(r, lim, "Signed limits: auto-pay 0.50 USDC, minimum runway 7 days, 24 h wait after a payout change", 8); }
    r.pngAtMk = r.mk;
    await r.wait(1800);
    const ver = await minBox(p, ["Policy version", "Signed by"], "main");
    if (ver) { await hoverBox(r, ver, "Policy version v1, signed by 1 Signer", 300, 0.4, 0.5); await focusBox(r, ver, "Policy version v1 · signed by 1 Signer, in their own wallet", 6); }
    await r.wait(1500);
    await r.end(1500);
  },
});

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
        if (take.answer) console.log(`${id} ANSWER: ${take.answer}`);
        if (take.greet) console.log(`${id} GREET: ${take.greet}`);
      } catch (e) { console.log(`${id}: FAILED ${e.message}`); }
      await ctx.close();
    }
  } finally { await browser.close(); }
}
const ids = process.argv.slice(2);
if (!ids.length) console.log("shots:", Object.keys(SHOTS).join(" ")); else await run(ids);
