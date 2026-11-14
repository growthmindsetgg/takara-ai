// Assemble the Takara AI demo video from recorded clips + narration.
// Usage (repo root): node video/tools/edit.mjs [--draft]
// Inputs:  video/narration.json, video/audio/<line>.mp3 + .words.json, video/audio/click.wav,
//          video/clips/<shot>.mp4 + <shot>.json (events), video/edit-plan.json (per-shot in/out/zooms).
// Output:  video/takara-demo-final.mp4 + video/takara-demo-final.srt
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const V = join(ROOT, "video");
const FF = join(V, ".venv", "Lib", "site-packages", "imageio_ffmpeg", "binaries", "ffmpeg-win-x86_64-v7.1.exe");
const DRAFT = process.argv.includes("--draft");
const TMP = join(V, "build");
mkdirSync(TMP, { recursive: true });

const N = JSON.parse(readFileSync(join(V, "narration.json"), "utf8"));
const PLAN = existsSync(join(V, "edit-plan.json")) ? JSON.parse(readFileSync(join(V, "edit-plan.json"), "utf8")) : {};
N.lines = N.lines.filter((l) => !(PLAN.drop ?? []).includes(l.id));
const X = PLAN.xfade ?? 0.35;      // crossfade between pieces
const PRE = PLAN.pre ?? 0.35;      // silence before each line
const POST = PLAN.post ?? 0.45;    // breath after each line
const TAIL = PLAN.tail ?? 1.6;     // hold after the last line
const FPS = 30;

const ff = (args) => execFileSync(FF, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
function mediaDuration(file) {
  const m = spawnSync(FF, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
  if (!m) throw new Error(`no duration for ${file}`);
  return +m[1] * 3600 + +m[2] * 60 + +m[3];
}
const words = (id) => JSON.parse(readFileSync(join(V, "audio", `${id}.words.json`), "utf8"));
const lineDur = (id) => { const w = words(id); const l = w[w.length - 1]; return Math.min(mediaDuration(join(V, "audio", `${id}.mp3`)), l.t + l.d + 0.15); };

// ---------- 1. pieces: one per shot, with output durations fitted to the narration ----------
const pieces = [];
const segments = [];
N.lines.forEach((line, li) => {
  const last = li === N.lines.length - 1;
  const ad = lineDur(line.id);
  const slot = PRE + ad + (last ? TAIL : POST);
  const shotIds = (PLAN.lines?.[line.id]?.shots) ?? line.shots;
  const shots = shotIds.map((sid) => {
    const file = join(V, "clips", `${sid}.mp4`);
    const has = existsSync(file);
    const clipDur = has ? mediaDuration(file) : 4;
    const ev = has && existsSync(join(V, "clips", `${sid}.json`)) ? JSON.parse(readFileSync(join(V, "clips", `${sid}.json`), "utf8")).events ?? [] : [];
    const p = PLAN.shots?.[sid] ?? {};
    const tin = p.in ?? 0, tout = Math.min(p.out ?? clipDur, clipDur);
    return { sid, file, has, clipDur, ev, tin, tout, nat: tout - tin, zooms: p.zooms, clicks: p.clicks, weight: p.weight };
  });
  const n = shots.length;
  const target = slot + n * X - (li === 0 ? 0 : 0);
  const natSum = shots.reduce((a, s) => a + s.nat, 0);
  // Each shot's output duration: proportional to its natural length (or plan weight).
  const wSum = shots.reduce((a, s) => a + (s.weight ?? s.nat), 0);
  shots.forEach((s) => {
    s.d = target * (s.weight ?? s.nat) / wSum;
    // speed: >1 plays faster. Keep it natural: between 0.85 and 1.35; the rest is freeze/trim.
    s.speed = Math.max(0.85, Math.min(1.35, s.nat / s.d));
    if (PLAN.shots?.[s.sid]?.speed) s.speed = PLAN.shots[s.sid].speed;
  });
  segments.push({ line, ad, slot, first: pieces.length, n });
  pieces.push(...shots.map((s) => ({ ...s, line: line.id })));
});

// timeline
let t = 0;
pieces.forEach((p, i) => { p.T = t; t += p.d - X; });
const total = pieces[pieces.length - 1].T + pieces[pieces.length - 1].d;
segments.forEach((s) => { s.T = pieces[s.first].T; s.voiceAt = s.T + PRE + (s.first === 0 ? 0 : X * 0.5); });

// ---------- 2. render pieces (zoom + speed + exact duration) ----------
function zoomExpr(zooms) {
  // Each zoom: {t1,t2 in clip time, box:{x,y,w,h}, z?}. Builds Z(t) and centre expressions over OUTPUT piece time.
  if (!zooms?.length) return null;
  const R = 0.7; // ramp seconds
  const parts = zooms.map((zm) => {
    const a = zm.a, b = zm.b;
    const zf = zm.z ?? Math.max(1.12, Math.min(1.55, Math.min(1920 / (zm.box.w * 1.5), 1080 / (zm.box.h * 1.5))));
    const ss = (e) => `(${e})*(${e})*(3-2*(${e}))`;
    const up = `clip((t-${a.toFixed(3)})/${R},0,1)`, down = `clip((${b.toFixed(3)}-t)/${R},0,1)`;
    const P = `(${ss(up)})*(${ss(down)})`;
    const cx = zm.box.x + zm.box.w / 2, cy = zm.box.y + zm.box.h / 2;
    return { P, zf, cx, cy };
  });
  // zooms don't overlap: sum of contributions
  const Zt = `(1${parts.map((q) => `+${(q.zf - 1).toFixed(3)}*${q.P}`).join("")})`;
  const CX = `(960${parts.map((q) => `+${(q.cx - 960).toFixed(1)}*${q.P}`).join("")})`;
  const CY = `(540${parts.map((q) => `+${(q.cy - 540).toFixed(1)}*${q.P}`).join("")})`;
  const e = (s) => s.replace(/,/g, "\\,");
  return `scale=w='trunc(1920*${e(Zt)}/2)*2':h='trunc(1080*${e(Zt)}/2)*2':eval=frame:flags=lanczos,` +
    `crop=1920:1080:x='clip(trunc(${e(CX)}*${e(Zt)}-960)\\,0\\,trunc(1920*${e(Zt)}/2)*2-1920)':y='clip(trunc(${e(CY)}*${e(Zt)}-540)\\,0\\,trunc(1080*${e(Zt)}/2)*2-1080)'`;
}

// clip time -> output piece time (after cuts and speed)
function clipToOut(p, ct) {
  let removed = 0;
  for (const [ca, cb] of p.cuts ?? []) if (ct > ca) removed += Math.min(ct, cb) - ca;
  return (p.head ?? 0) + (ct - p.tin - removed) / p.speed;
}
// narration word -> output piece time
function wordToOut(p, word, which = "start", nth = 1) {
  const seg = segments.find((s) => s.line.id === (p.wordLine ?? p.line));
  const w = words(seg.line.id);
  const clean = (x) => x.toLowerCase().replace(/[^a-z0-9.]/g, "").replace(/\.$/, "");
  let k = 0;
  const hit = w.find((x) => clean(x.w) === clean(word) && ++k === nth);
  if (!hit) throw new Error(`word "${word}" not in ${seg.line.id}`);
  return seg.voiceAt + hit.t + (which === "end" ? hit.d : 0) - p.T;
}
pieces.forEach((p, i) => {
  p.out = join(TMP, `p${String(i).padStart(2, "0")}_${p.sid}.mp4`);
  const plan = PLAN.shots?.[p.sid] ?? {};
  p.cuts = plan.cuts ?? [];
  p.head = plan.head ?? 0;
  const cutDur = p.cuts.reduce((acc, [ca, cb]) => acc + (cb - ca), 0);
  if (!plan.speed) p.speed = Math.max(0.85, Math.min(1.35, (p.nat - cutDur) / Math.max(0.5, p.d - p.head)));
  const raw = p.zooms ?? autoZooms(p);
  const zooms = raw.map((zm) => ({ ...zm,
    a: zm.w1 ? wordToOut(p, zm.w1, "start", zm.n1 ?? 1) + (zm.lead ?? -0.25) : clipToOut(p, zm.t1),
    b: zm.w2 ? wordToOut(p, zm.w2, "end", zm.n2 ?? 1) + (zm.hold ?? 0.6) : zm.dur ? undefined : clipToOut(p, zm.t2) }))
    .map((zm) => ({ ...zm, b: zm.b ?? zm.a + zm.dur }));
  p.zoomsUsed = zooms;
  const z = zoomExpr(zooms);
  const sel = p.cuts.length ? `select='not(${p.cuts.map(([ca, cb]) => `between(t\\,${(ca - p.tin).toFixed(3)}\\,${(cb - p.tin).toFixed(3)})`).join("+")})',` : "";
  const vf = [
    "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=white",
    `setpts=PTS-STARTPTS`, sel ? sel + "setpts=N/(30*TB)" : null,
    `setpts=PTS/${p.speed.toFixed(4)}`, `fps=${FPS}`,
    p.head ? `tpad=start_mode=clone:start_duration=${p.head}` : null,
    `tpad=stop_mode=clone:stop_duration=${(p.d + 1).toFixed(2)}`,
    z, `trim=duration=${p.d.toFixed(3)}`, "setpts=PTS-STARTPTS", "format=yuv420p",
  ].filter(Boolean).join(",");
  const input = p.has ? ["-ss", String(p.tin), "-to", String(p.tout), "-i", p.file] : ["-f", "lavfi", "-i", `color=c=0x334155:s=1920x1080:r=30:d=${p.d + 1}`];
  if (!p.has) console.warn(`MISSING clip ${p.sid}: placeholder used`);
  const key = createHash("sha1").update(JSON.stringify([input, vf, DRAFT, p.has ? statSync(p.file).mtimeMs : 0])).digest("hex");
  const keyFile = p.out + ".key";
  if (existsSync(p.out) && existsSync(keyFile) && readFileSync(keyFile, "utf8") === key) {
    console.log(`piece ${i} ${p.sid}: cached`); return;
  }
  ff([...input, "-an", "-vf", vf, "-c:v", "libx264", "-preset", DRAFT ? "veryfast" : "medium", "-crf", DRAFT ? "23" : "15", "-r", String(FPS), p.out]);
  writeFileSync(keyFile, key);
  console.log(`piece ${i} ${p.sid}: ${p.d.toFixed(2)}s at ${p.T.toFixed(2)}s speed ${p.speed.toFixed(2)} zooms ${zooms.map((q) => q.a.toFixed(1) + "-" + q.b.toFixed(1)).join(" ")}`);
});

function autoZooms(p) {
  const f = p.ev.filter((e) => e.type === "focus" && e.box && e.t >= p.tin && e.t <= p.tout - 0.8);
  const out = [];
  for (const e of f) {
    if (out.length >= 2) break;
    const prev = out[out.length - 1];
    if (prev && e.t < prev.t2 + 0.6) continue;
    out.push({ t1: e.t + 0.2, t2: Math.min(e.t + 3.2, p.tout - 0.3), box: e.box });
  }
  return out;
}

// ---------- 3. video: crossfade chain ----------
const vidOnly = join(TMP, "video_only.mp4");
{
  const inputs = pieces.flatMap((p) => ["-i", p.out]);
  let g = pieces.map((_, i) => `[${i}:v]fps=30,settb=1/30,setsar=1,format=yuv420p[n${i}];`).join(""), prev = "[n0]";
  pieces.slice(1).forEach((p, k) => {
    const i = k + 1, lbl = i === pieces.length - 1 ? "[vx]" : `[v${i}]`;
    g += `${prev}[n${i}]xfade=transition=fade:duration=${X}:offset=${p.T.toFixed(3)}${lbl};`;
    prev = lbl;
  });
  g += `${prev}fade=t=in:st=0:d=0.25,fade=t=out:st=${(total - 0.6).toFixed(3)}:d=0.6,format=yuv420p[v]`;
  ff([...inputs, "-filter_complex", g, "-map", "[v]", "-c:v", "libx264", "-preset", DRAFT ? "veryfast" : "medium", "-crf", DRAFT ? "23" : "15", vidOnly]);
}

// ---------- 4. audio: narration + clicks, then loudness to -16 LUFS ----------
const clicks = [];
pieces.forEach((p) => {
  const list = p.clicks ?? p.ev.filter((e) => e.type === "click").map((e) => e.t);
  for (const ct of list) {
    if (ct < p.tin || ct > p.tout) continue;
    if ((p.cuts ?? []).some(([ca, cb]) => ct > ca && ct < cb)) continue;
    const at = p.T + clipToOut(p, ct);
    if (at < p.T + p.d - 0.05) clicks.push(at);
  }
});
const mixWav = join(TMP, "mix.wav");
{
  const ins = [];
  let g = "";
  segments.forEach((s, k) => { ins.push("-i", join(V, "audio", `${s.line.id}.mp3`)); g += `[${k}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(s.voiceAt * 1000)}:all=1[n${k}];`; });
  const ci = segments.length;
  ins.push("-i", join(V, "audio", "click.wav"));
  if (clicks.length) {
    g += `[${ci}:a]volume=0.55,asplit=${clicks.length}${clicks.map((_, j) => `[c${j}]`).join("")};`;
    clicks.forEach((c, j) => { g += `[c${j}]adelay=${Math.round(c * 1000)}:all=1[d${j}];`; });
  }
  const labels = segments.map((_, k) => `[n${k}]`).join("") + clicks.map((_, j) => `[d${j}]`).join("");
  g += `${labels}amix=inputs=${segments.length + clicks.length}:normalize=0:duration=longest,apad=whole_dur=${total.toFixed(3)},atrim=0:${total.toFixed(3)}[a]`;
  ff([...ins, "-filter_complex", g, "-map", "[a]", "-c:a", "pcm_s16le", mixWav]);
}
// two-pass loudnorm
const lr = spawnSync(FF, ["-hide_banner", "-i", mixWav, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"], { encoding: "utf8" }).stderr;
const meas = JSON.parse(lr.slice(lr.lastIndexOf("{"), lr.lastIndexOf("}") + 1));
const normWav = join(TMP, "mix_norm.wav");
ff(["-i", mixWav, "-af", `loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=${meas.input_i}:measured_TP=${meas.input_tp}:measured_LRA=${meas.input_lra}:measured_thresh=${meas.input_thresh}:offset=${meas.target_offset}:linear=true,aresample=48000`, "-c:a", "pcm_s16le", normWav]);

// ---------- 5. captions ----------
const fmt = (s) => { const ms = Math.round(s * 1000); const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60, r = ms % 1000; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(r).padStart(3, "0")}`; };
const cues = [];
segments.forEach((s) => {
  const w = words(s.line.id);
  // Rebuild display text from the narration so punctuation survives; map word timings in order.
  const tokens = s.line.text.split(/\s+/);
  let wi = 0, cur = [], start = null, lastEnd = 0;
  const flush = () => { if (cur.length) { cues.push({ a: s.voiceAt + start, b: s.voiceAt + lastEnd + 0.25, text: cur.join(" ") }); cur = []; start = null; } };
  for (const tok of tokens) {
    const ww = w[Math.min(wi, w.length - 1)];
    if (cur.length && (cur.join(" ") + " " + tok).length > 36) flush();
    if (start === null) start = ww.t;
    lastEnd = ww.t + ww.d;
    cur.push(tok);
    wi++;
    const len = cur.join(" ").length;
    if (/[.?!]$/.test(tok) || (/[,:;]$/.test(tok) && len > 18)) flush();
  }
  flush();
});
for (let i = 0; i < cues.length - 1; i++) cues[i].b = Math.min(cues[i].b, cues[i + 1].a - 0.02);
const srt = cues.map((c, i) => `${i + 1}\n${fmt(c.a)} --> ${fmt(c.b)}\n${c.text}\n`).join("\n");
const srtPath = join(V, "takara-demo-final.srt");
writeFileSync(srtPath, srt, "utf8");

// ---------- 6. final mux with burned-in captions ----------
const out = join(V, DRAFT ? "takara-demo-draft.mp4" : "takara-demo-final.mp4");
const style = "FontName=Segoe UI Semibold,FontSize=15,PrimaryColour=&H00FFFFFF,OutlineColour=&H30101010,BackColour=&H30101010,BorderStyle=4,Outline=0,Shadow=0,MarginV=22,Alignment=2";
execFileSync(FF, ["-hide_banner", "-loglevel", "error", "-y", "-i", vidOnly, "-i", normWav,
  "-vf", `subtitles=takara-demo-final.srt:force_style='${style}'`,
  "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", DRAFT ? "veryfast" : "medium", "-crf", DRAFT ? "23" : "18", "-profile:v", "high", "-level", "4.1",
  "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-shortest", out], { cwd: V, stdio: "inherit" });

writeFileSync(join(TMP, "timeline.json"), JSON.stringify({ total, segments: segments.map((s) => ({ id: s.line.id, T: s.T, voiceAt: s.voiceAt, ad: s.ad })), pieces: pieces.map((p) => ({ sid: p.sid, T: p.T, d: p.d, speed: p.speed, tin: p.tin, tout: p.tout, zooms: p.zoomsUsed })), clicks }, null, 1));
console.log(`\n${out}\n${total.toFixed(2)} s, ${clicks.length} clicks, loudness in ${meas.input_i} LUFS`);
