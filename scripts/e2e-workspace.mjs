#!/usr/bin/env node
// End-to-end acceptance gate for business workspaces (docs/workspace-api.md).
//
//   node scripts/e2e-workspace.mjs --base <url> --network testnet [--check-placeholders]
//   node scripts/e2e-workspace.mjs --self-test          (offline: base58, borsh, sha256, ed25519)
//
// Options:
//   --base <url>            server to test (default $TAKARA_BASE or the local server below)
//   --network <id>          testnet (default) or mainnet
//   --accounts a,b,c        owner, employee, outsider (default: the takara-ai-hq testnet accounts)
//   --check-placeholders    also fetch <base>/app and fail on placeholder markers
//
// Sign-in is real NEP-413: the script asks the server for a challenge, signs it locally with the
// account's full-access key from the NEAR CLI keychain (~/.near-credentials/<network>/<account>.json),
// and sends only accountId, publicKey, nonce and the signature. Private keys never leave this process
// and are never printed; session tokens are never printed either.
//
// Zero dependencies: Node's crypto does ed25519 and sha256, base58 and borsh are written out below.
// Every check prints PASS or FAIL with the reason. Exit code 0 only when nothing failed.
// The business it creates is deleted at the end, also when a step fails.
import crypto from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_BASE = "http://localhost:8787";
const DEFAULT_ACCOUNTS = { testnet: ["takara-ai-hq.testnet", "signer.takara-ai-hq.testnet", "agent.takara-ai-hq.testnet"] };
const SIGN_IN_MESSAGE = "Sign in to Takara AI";
const SIGN_IN_RECIPIENT = "takara-ai.vercel.app";
const NEP413_TAG = 2 ** 31 + 413; // 2147484061, borsh u32 LE = 9d 01 00 80
const PLACEHOLDER_MARKERS = ["pvtag", ">Preview<", "HOW[", "data-how"];

// ------------------------------------------------------------------ args
function parseArgs(argv) {
  const o = { base: process.env.TAKARA_BASE || DEFAULT_BASE, network: "testnet", accounts: null, checkPlaceholders: false, selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === "--base") o.base = val();
    else if (a === "--network") o.network = val();
    else if (a === "--accounts") o.accounts = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--check-placeholders") o.checkPlaceholders = true;
    else if (a === "--self-test") o.selfTest = true;
    else if (a === "-h" || a === "--help") { console.log(readFileSync(new URL(import.meta.url)).toString().split("\n").slice(1, 13).map((l) => l.replace(/^\/\/ ?/, "")).join("\n")); process.exit(0); }
    else throw new Error(`unknown argument ${a}`);
  }
  o.base = o.base.replace(/\/+$/, "");
  if (!["testnet", "mainnet"].includes(o.network)) throw new Error(`--network must be testnet or mainnet`);
  o.accounts = o.accounts || DEFAULT_ACCOUNTS[o.network];
  if (!o.accounts || o.accounts.length !== 3) throw new Error(`need three accounts (--accounts owner,employee,outsider)`);
  return o;
}

// ------------------------------------------------------------------ base58 (bitcoin alphabet, as NEAR uses)
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_MAP = new Map([...B58].map((c, i) => [c, i]));
export function base58Decode(s) {
  let n = 0n;
  for (const c of s) {
    const v = B58_MAP.get(c);
    if (v === undefined) throw new Error("invalid base58 character");
    n = n * 58n + BigInt(v);
  }
  const bytes = [];
  while (n > 0n) { bytes.push(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c !== "1") break; bytes.push(0); }
  return Buffer.from(bytes.reverse());
}
export function base58Encode(buf) {
  let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0"));
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; s = "1" + s; }
  return s;
}

// ------------------------------------------------------------------ borsh NEP-413 payload
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const borshString = (s) => { const b = Buffer.from(s, "utf8"); return Buffer.concat([u32le(b.length), b]); };
/** borsh(tag u32) ‖ borsh({message: string, nonce: [u8;32], recipient: string, callbackUrl: Option<string>}) */
export function nep413Bytes({ message, nonce, recipient, callbackUrl = null }) {
  if (!Buffer.isBuffer(nonce) || nonce.length !== 32) throw new Error("nonce must be 32 bytes");
  const cb = callbackUrl == null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), borshString(callbackUrl)]);
  return Buffer.concat([u32le(NEP413_TAG), borshString(message), nonce, borshString(recipient), cb]);
}
export const sha256 = (b) => crypto.createHash("sha256").update(b).digest();

// ------------------------------------------------------------------ keychain
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** Loads one account's full-access key. Returns {account, publicKey, sign(bytes) -> base64}; the key object never leaves this closure. */
function loadKey(network, account) {
  const dir = join(homedir(), ".near-credentials", network);
  let file = join(dir, `${account}.json`);
  if (!existsSync(file)) {
    const sub = join(dir, account);
    const f = existsSync(sub) ? readdirSync(sub).find((n) => n.endsWith(".json")) : null;
    if (!f) throw new Error(`no key for ${account} in ${dir}`);
    file = join(sub, f);
  }
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const publicKey = String(raw.public_key || "");
  const privateKey = String(raw.private_key || "");
  if (!publicKey.startsWith("ed25519:") || !privateKey.startsWith("ed25519:")) throw new Error(`${account}: keychain entry is not an ed25519 key`);
  const secret = base58Decode(privateKey.slice(8));
  if (secret.length !== 64 && secret.length !== 32) throw new Error(`${account}: unexpected secret key length`);
  const seed = secret.subarray(0, 32);
  const keyObject = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  const derivedPub = Buffer.from(crypto.createPublicKey(keyObject).export({ format: "jwk" }).x, "base64url");
  const filePub = base58Decode(publicKey.slice(8));
  if (!derivedPub.equals(filePub) || (secret.length === 64 && !secret.subarray(32).equals(filePub))) throw new Error(`${account}: private key does not match public_key in the keychain`);
  secret.fill(0);
  const pubObject = crypto.createPublicKey(keyObject);
  return {
    account,
    publicKey,
    sign: (bytes) => crypto.sign(null, bytes, keyObject).toString("base64"),
    verify: (bytes, sigB64) => crypto.verify(null, bytes, pubObject, Buffer.from(sigB64, "base64")),
  };
}

// ------------------------------------------------------------------ output
let passed = 0, failed = 0, notes = 0;
const failures = [];
let stepNo = 0;
const step = (title) => { stepNo++; console.log(`\n== Step ${stepNo}: ${title}`); };
const pass = (label) => { passed++; console.log(`PASS  ${label}`); };
const note = (label) => { notes++; console.log(`NOTE  ${label}`); };
function fail(label, reason, res) {
  failed++;
  console.log(`FAIL  ${label}\n      reason: ${reason}`);
  if (res && res.request) failures.push({ step: stepNo, label, reason, request: res.request, status: res.status, response: res.snippet });
  else failures.push({ step: stepNo, label, reason });
}
const check = (label, cond, reason, res) => (cond ? (pass(label), true) : (fail(label, reason, res), false));
class Abort extends Error {}
const must = (ok, why) => { if (!ok) throw new Abort(why); };

/** Hide anything token-like before it is printed. */
function redact(v) {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /token|secret|private/i.test(k) ? "<redacted>" : redact(x)]));
  return v;
}
const clip = (s, n = 400) => (s.length > n ? s.slice(0, n) + "..." : s);

// ------------------------------------------------------------------ http
let BASE = DEFAULT_BASE;
async function http(method, path, { token, body, timeout = 20000, raw = false } = {}) {
  const headers = { accept: raw ? "*/*" : "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const request = `${method} ${path}${body !== undefined ? " " + JSON.stringify(redact(body)) : ""}`;
  let r, text;
  try {
    r = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout), redirect: "manual" });
    text = await r.text();
  } catch (e) {
    return { status: 0, json: null, text: "", request, snippet: `network error: ${e.message}`, headers: new Headers() };
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  const snippet = clip(json !== null ? JSON.stringify(redact(json)) : text);
  if (r.status === 429) console.log(`      (rate limited: ${request} -> 429 ${snippet})`);
  return { status: r.status, json, text, request, snippet, headers: r.headers };
}
const desc = (res) => `${res.request} -> ${res.status} ${res.snippet}`;
const ok2xx = (res) => res.status >= 200 && res.status < 300;
function expectStatus(label, res, allowed) {
  const okay = Array.isArray(allowed) ? allowed.includes(res.status) : allowed === "2xx" ? ok2xx(res) : res.status === allowed;
  return check(label, okay, `expected ${Array.isArray(allowed) ? allowed.join("/") : allowed}, got ${desc(res)}`, res);
}
/** A list response may be a bare array or wrapped ({members:[...]}, {items:[...]}). */
function listOf(json, ...keys) {
  if (Array.isArray(json)) return json;
  if (json && typeof json === "object") for (const k of [...keys, "items", "data", "results"]) if (Array.isArray(json[k])) return json[k];
  return null;
}
/** A record response may be bare or wrapped ({sub:{...}}). */
const recordOf = (json, ...keys) => { if (json && typeof json === "object") for (const k of keys) if (json[k] && typeof json[k] === "object" && !Array.isArray(json[k])) return json[k]; return json; };
const sameAmount = (a, n) => a !== undefined && a !== null && Number(a) === n;

// ------------------------------------------------------------------ dates (business timezone is UTC)
const todayUtc = () => new Date().toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = new Date(ymd + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ------------------------------------------------------------------ sign-in
async function challengeAndSign(network, key, { accountId = key.account } = {}) {
  const ch = await http("POST", "/api/auth/challenge", { body: { network } });
  if (!ok2xx(ch) || !ch.json) return { error: `challenge failed: ${desc(ch)}`, res: ch };
  const { nonce, message, recipient } = ch.json;
  // Never sign anything other than the documented sign-in message.
  if (message !== SIGN_IN_MESSAGE || recipient !== SIGN_IN_RECIPIENT) return { error: `challenge has unexpected message/recipient (${JSON.stringify({ message, recipient })}); refusing to sign`, res: ch };
  const nonceBytes = Buffer.from(String(nonce || ""), "base64");
  if (nonceBytes.length !== 32) return { error: `challenge nonce is not 32 bytes base64 (${JSON.stringify(nonce)})`, res: ch };
  const signature = key.sign(sha256(nep413Bytes({ message, nonce: nonceBytes, recipient })));
  return { body: { network, accountId, publicKey: key.publicKey, signature, nonce } };
}
async function signIn(network, key, label) {
  const c = await challengeAndSign(network, key);
  if (c.error) { fail(`${label}: sign in as ${key.account}`, c.error, c.res); return null; }
  const v = await http("POST", "/api/auth/verify", { body: c.body });
  const good = ok2xx(v) && v.json && typeof v.json.token === "string" && v.json.token.length > 20 && v.json.accountId === key.account && v.json.network === network;
  if (!check(`${label}: sign in as ${key.account} -> token (${good ? v.json.token.length + " chars" : "none"})`, good, `verify did not return {token, accountId, network}: ${desc(v)}`, v)) return null;
  return { token: v.json.token, memberships: v.json.memberships, verifyBody: c.body };
}

// ------------------------------------------------------------------ self-test (offline)
function selfTest(opts) {
  console.log("Self-test (offline)");
  // base58 vectors
  check("base58 decode '2NEpo7TZRRrLZSi2U' = 'Hello World!'", base58Decode("2NEpo7TZRRrLZSi2U").toString() === "Hello World!", "mismatch");
  check("base58 leading zeros round-trip", base58Encode(Buffer.from([0, 0, 1, 2, 255])) === "11" + base58Encode(Buffer.from([1, 2, 255])) && base58Decode(base58Encode(Buffer.from([0, 0, 1, 2, 255]))).equals(Buffer.from([0, 0, 1, 2, 255])), "mismatch");
  // sha256 vector
  check("sha256('abc')", sha256(Buffer.from("abc")).toString("hex") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "mismatch");
  // borsh layout
  const nonce = Buffer.alloc(32, 7);
  const p = nep413Bytes({ message: SIGN_IN_MESSAGE, nonce, recipient: SIGN_IN_RECIPIENT });
  check("borsh tag bytes = 9d 01 00 80", p.subarray(0, 4).toString("hex") === "9d010080", p.subarray(0, 4).toString("hex"));
  const m = Buffer.from(SIGN_IN_MESSAGE), r = Buffer.from(SIGN_IN_RECIPIENT);
  const expected = Buffer.concat([Buffer.from("9d010080", "hex"), u32le(m.length), m, nonce, u32le(r.length), r, Buffer.from([0])]);
  check(`borsh payload layout (${p.length} bytes: tag, len+message, 32 raw nonce, len+recipient, 00)`, p.equals(expected) && p.length === 4 + 4 + m.length + 32 + 4 + r.length + 1, "layout mismatch");
  check("borsh Some(callbackUrl) = 01 + len + bytes", nep413Bytes({ message: "m", nonce, recipient: "r", callbackUrl: "cb" }).subarray(-7).toString("hex") === "01" + "02000000" + Buffer.from("cb").toString("hex"), "mismatch");
  // keys: load, derive, sign, verify
  for (const a of opts.accounts) {
    try {
      const k = loadKey(opts.network, a);
      const msg = sha256(p);
      const sig = k.sign(msg);
      const tampered = Buffer.from(msg); tampered[0] ^= 1;
      check(`${a}: key loads, matches public_key, signature verifies (64 bytes)`, Buffer.from(sig, "base64").length === 64 && k.verify(msg, sig) && !k.verify(tampered, sig), "sign/verify failed");
    } catch (e) { fail(`${a}: key loads`, e.message); }
  }
}

// ------------------------------------------------------------------ the gate
async function run(opts) {
  BASE = opts.base;
  const NET = opts.network;
  const TS = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const TODAY = todayUtc();
  console.log(`E2E workspace gate: base ${BASE}, network ${NET}, today ${TODAY} (UTC)`);
  const [kA, kB, kC] = opts.accounts.map((a) => loadKey(NET, a));
  console.log(`Accounts: A (owner) ${kA.account}, B (employee) ${kB.account}, C (outsider) ${kC.account}`);

  let bizId = null, deleted = false, A = null;
  const bizName = `E2E Test Co ${TS}`;
  try {
    // ---------------------------------------------------------- 1
    step("sign in A, B and C");
    A = await signIn(NET, kA, "A");
    const B = await signIn(NET, kB, "B");
    const C = await signIn(NET, kC, "C");
    must(A && B && C, "sign-in failed; nothing else can run");
    {
      const replay = await http("POST", "/api/auth/verify", { body: A.verifyBody });
      check("replaying a used nonce is refused (single use)", [400, 401, 403, 409].includes(replay.status), `expected 400/401, got ${desc(replay)}`, replay);
    }

    // ---------------------------------------------------------- 2
    step("A starts with no memberships, creates a business");
    {
      const me = await http("GET", "/api/v1/me", { token: A.token });
      must(expectStatus("A GET /me", me, 200), "GET /me failed");
      let ms = listOf(me.json?.memberships) || [];
      // Leftovers from an earlier crashed run: delete only A-owned E2E businesses. Anything else is a FAIL.
      for (const m of ms.filter((x) => x.role === "owner" && String(x.name || "").startsWith("E2E Test Co "))) {
        const d = await http("DELETE", `/api/v1/biz/${encodeURIComponent(m.bizId)}`, { token: A.token });
        note(`deleted leftover "${m.name}" (${m.bizId}) from an earlier run -> ${d.status}`);
      }
      const me2 = await http("GET", "/api/v1/me", { token: A.token });
      ms = listOf(me2.json?.memberships) || [];
      check("A has no memberships", ms.length === 0, `A already belongs to ${JSON.stringify(ms)}`, me2);
      check("/me reports accountId and network", me2.json?.accountId === kA.account && me2.json?.network === NET, desc(me2), me2);

      const cr = await http("POST", "/api/v1/biz", { token: A.token, body: { name: bizName, timezone: "UTC" } });
      const biz = recordOf(cr.json, "business");
      bizId = biz?.id ?? null;
      must(check(`A creates "${bizName}"`, ok2xx(cr) && bizId, `expected Business with id, got ${desc(cr)}`, cr), "business not created");
      check("Business record: name, network, createdBy, USDC, UTC, no treasury", biz.name === bizName && biz.network === NET && biz.createdBy === kA.account && biz.currency === "USDC" && biz.timezone === "UTC" && biz.treasury == null, `got ${JSON.stringify(biz)}`, cr);
      const g = await http("GET", `/api/v1/biz/${bizId}`, { token: A.token });
      check("A GET biz -> business + me.role owner", ok2xx(g) && g.json?.business?.name === bizName && g.json?.me?.role === "owner" && g.json?.me?.accountId === kA.account, desc(g), g);
      const me3 = await http("GET", "/api/v1/me", { token: A.token });
      check("A /me lists the business as owner", (listOf(me3.json?.memberships) || []).some((m) => m.bizId === bizId && m.role === "owner" && m.name === bizName), desc(me3), me3);
    }
    const P = `/api/v1/biz/${bizId}`;

    // ---------------------------------------------------------- 3
    step("subscriptions and a bill");
    const monthlyVendor = `E2E Monthly ${TS}`, yearlyVendor = `E2E Yearly ${TS}`, billVendor = `E2E Bill ${TS}`;
    const yearlyStart = addDays(TODAY, 10), billDue = addDays(TODAY, 3);
    let monthlyId = null, yearlyId = null, billId = null;
    const findSub = async (id) => { const l = await http("GET", `${P}/subs`, { token: A.token }); return { res: l, sub: (listOf(l.json, "subs", "subscriptions") || []).find((s) => s.id === id) }; };
    {
      const r = await http("POST", `${P}/subs`, { token: A.token, body: { vendor: monthlyVendor, amount: "12.5", cadence: "monthly", startDate: "2026-01-31" } });
      const s = recordOf(r.json, "sub", "subscription");
      monthlyId = s?.id ?? null;
      must(check("add monthly sub 12.5 from 2026-01-31", ok2xx(r) && monthlyId, desc(r), r), "monthly sub not created");
      check("monthly sub: amount 12.5, USDC, active, remindDays 7", sameAmount(s.amount, 12.5) && s.currency === "USDC" && s.status === "active" && Number(s.remindDays) === 7, `got ${JSON.stringify(s)}`, r);
      if (typeof s.amount !== "string") note(`amount came back as ${typeof s.amount} (${JSON.stringify(s.amount)}); the contract says decimal string`);
      check("monthly sub: nextDueDate = 2026-01-31 (anchor day, advances only when paid)", s.nextDueDate === "2026-01-31", `nextDueDate is ${JSON.stringify(s.nextDueDate)}`, r);

      for (const want of ["2026-02-28", "2026-03-31"]) {
        const pd = await http("POST", `${P}/subs/${monthlyId}/paid`, { token: A.token, body: {} });
        expectStatus(`mark monthly sub paid`, pd, "2xx");
        const { res, sub } = await findSub(monthlyId);
        check(`monthly sub nextDueDate advanced to ${want}`, sub?.nextDueDate === want, `nextDueDate is ${JSON.stringify(sub?.nextDueDate)} (paid response: ${pd.snippet})`, res);
      }

      const y = await http("POST", `${P}/subs`, { token: A.token, body: { vendor: yearlyVendor, amount: "240", cadence: "yearly", startDate: yearlyStart, endDate: "2028-12-31" } });
      const ys = recordOf(y.json, "sub", "subscription");
      yearlyId = ys?.id ?? null;
      check(`add yearly sub from ${yearlyStart} with endDate 2028-12-31`, ok2xx(y) && yearlyId && ys.endDate === "2028-12-31" && ys.nextDueDate === yearlyStart && ys.cadence === "yearly", desc(y), y);

      const b = await http("POST", `${P}/bills`, { token: A.token, body: { vendor: billVendor, amount: "75.25", currency: "USDC", dueDate: billDue } });
      const bl = recordOf(b.json, "bill");
      billId = bl?.id ?? null;
      check(`add one-off bill 75.25 due ${billDue}`, ok2xx(b) && billId && bl.status === "open" && bl.dueDate === billDue && sameAmount(bl.amount, 75.25), desc(b), b);
    }

    // ---------------------------------------------------------- 4
    step("schedule, alerts, CSV export");
    {
      const sc = await http("GET", `${P}/schedule?days=60`, { token: A.token });
      const items = listOf(sc.json, "schedule") || [];
      expectStatus("GET schedule?days=60", sc, 200);
      check(`schedule has the bill on ${billDue}`, items.some((i) => i.kind === "bill" && i.id === billId && i.date === billDue), `items: ${sc.snippet}`, sc);
      check(`schedule has the yearly sub on ${yearlyStart}`, items.some((i) => i.kind === "sub" && i.id === yearlyId && i.date === yearlyStart), `items: ${sc.snippet}`, sc);
      // The contract doesn't say where a past-due cycle sits in the schedule, so only its presence is checked.
      check("schedule has the monthly sub (overdue since 2026-03-31)", items.some((i) => i.kind === "sub" && i.id === monthlyId), `items: ${sc.snippet}`, sc);
      check("schedule is sorted by date", items.every((x, i) => i === 0 || String(items[i - 1].date) <= String(x.date)), `order: ${items.map((i) => i.date).join(", ")}`, sc);

      const al = await http("GET", `${P}/alerts`, { token: A.token });
      expectStatus("GET alerts", al, 200);
      const alText = al.text || "";
      check("alerts include the bill due within remind days", alText.includes(billId) || alText.includes(billVendor), `alerts: ${al.snippet}`, al);
      check("alerts include the overdue monthly sub", alText.includes(monthlyId) || alText.includes(monthlyVendor), `alerts: ${al.snippet}`, al);

      const cs = await http("GET", `${P}/export.csv?what=subs`, { token: A.token, raw: true });
      check("export.csv?what=subs has both subs", cs.status === 200 && cs.text.includes(monthlyVendor) && cs.text.includes(yearlyVendor) && cs.text.split(/\r?\n/).filter(Boolean).length >= 3, desc(cs), cs);
      check("export.csv is served as text/csv", /text\/csv/i.test(cs.headers.get("content-type") || ""), `content-type ${cs.headers.get("content-type")}`, cs);
      const cb = await http("GET", `${P}/export.csv?what=bills`, { token: A.token, raw: true });
      check("export.csv?what=bills has the bill", cb.status === 200 && cb.text.includes(billVendor), desc(cb), cb);
    }

    // ---------------------------------------------------------- 5
    step("A invites B as employee; B accepts");
    let usedCode = null;
    {
      const inv = await http("POST", `${P}/invites`, { token: A.token, body: { name: "E2E Employee", role: "employee", payAmount: "100", payCadence: "monthly" } });
      usedCode = inv.json?.code ?? null;
      must(check("A creates an employee invite (pay 100 monthly) -> {code, url}", ok2xx(inv) && usedCode && typeof inv.json.url === "string" && inv.json.url.includes(usedCode), desc(inv), inv), "invite not created");

      const rd = await http("GET", `/api/v1/invites/${encodeURIComponent(usedCode)}`, { token: B.token });
      const keys = rd.json && typeof rd.json === "object" ? Object.keys(rd.json) : [];
      check("B reads the invite: business name and role", ok2xx(rd) && rd.json.bizName === bizName && rd.json.role === "employee", desc(rd), rd);
      check("invite read exposes nothing beyond {bizName, role, name}", ok2xx(rd) && keys.every((k) => ["bizName", "role", "name"].includes(k)), `keys: ${keys.join(", ")}`, rd);

      const ac = await http("POST", `/api/v1/invites/${encodeURIComponent(usedCode)}/accept`, { token: B.token, body: { name: "E2E Employee B", payoutAddress: kB.account } });
      const m = recordOf(ac.json, "member");
      must(check("B accepts with a name and payout address", ok2xx(ac) && m?.accountId === kB.account, desc(ac), ac), "B could not accept");
      check("B's member record: employee, name, payout, pay 100 monthly", m.role === "employee" && m.name === "E2E Employee B" && m.payout?.address === kB.account && sameAmount(m.pay?.amount, 100) && m.pay?.cadence === "monthly", `got ${JSON.stringify(m)}`, ac);

      const me = await http("GET", "/api/v1/me", { token: B.token });
      check("B /me shows the membership as employee", (listOf(me.json?.memberships) || []).some((x) => x.bizId === bizId && x.role === "employee" && x.name === bizName), desc(me), me);
      const li = await http("GET", `${P}/invites`, { token: A.token });
      check("the accepted invite is gone from A's invite list", ok2xx(li) && !(li.text || "").includes(usedCode), desc(li), li);
    }

    // ---------------------------------------------------------- 6
    step("employee limits for B");
    {
      const ml = await http("GET", `${P}/members`, { token: B.token });
      const list = listOf(ml.json, "members") || [];
      check("B lists members -> only B", ok2xx(ml) && list.length === 1 && list[0].accountId === kB.account, desc(ml), ml);
      expectStatus("B reads subs -> 403", await http("GET", `${P}/subs`, { token: B.token }), 403);
      expectStatus("B reads bills -> 403", await http("GET", `${P}/bills`, { token: B.token }), 403);
      expectStatus("B exports subs CSV -> 403", await http("GET", `${P}/export.csv?what=subs`, { token: B.token, raw: true }), 403);
      expectStatus("B renames the business -> 403", await http("PATCH", P, { token: B.token, body: { name: "E2E renamed by employee" } }), 403);
      const sc = await http("GET", `${P}/schedule?days=60`, { token: B.token });
      const items = listOf(sc.json, "schedule") || [];
      check("B's schedule holds only B's own pay", ok2xx(sc) && items.every((i) => i.kind === "pay" && (i.id === kB.account || !i.id || String(i.id).includes(kB.account))), desc(sc), sc);

      const newAddr = kC.account;
      const rq = await http("POST", `${P}/members/${kB.account}/payout`, { token: B.token, body: { address: newAddr } });
      const rm = recordOf(rq.json, "member");
      check("B changes own payout address -> pending, old address still active", ok2xx(rq) && rm?.payoutPending?.address === newAddr && rm?.payout?.address === kB.account, desc(rq), rq);
      expectStatus("B cannot approve own payout change -> 403", await http("POST", `${P}/members/${kB.account}/payout/approve`, { token: B.token, body: {} }), 403);
      const ap = await http("POST", `${P}/members/${kB.account}/payout/approve`, { token: A.token, body: {} });
      expectStatus("A approves B's payout change", ap, "2xx");
      const al = await http("GET", `${P}/members`, { token: A.token });
      const bRec = (listOf(al.json, "members") || []).find((x) => x.accountId === kB.account);
      check("change applied: payout = new address, nothing pending", bRec?.payout?.address === newAddr && !bRec?.payoutPending, `B's record: ${JSON.stringify(bRec)}`, al);
    }

    // ---------------------------------------------------------- 7
    step("isolation: C (not a member) gets 403/404 everywhere");
    {
      const probes = [
        ["GET", P], ["GET", `${P}/subs`], ["GET", `${P}/bills`], ["GET", `${P}/members`],
        ["GET", `${P}/export.csv?what=subs`], ["GET", `${P}/export.csv?what=members`], ["GET", `${P}/schedule?days=60`],
        ["GET", `${P}/alerts`], ["GET", `${P}/activity`], ["GET", `${P}/invites`],
        ["POST", `${P}/ask`, { question: "what's due this week" }],
        ["PATCH", P, { name: "E2E hijacked" }],
        ["POST", `${P}/subs`, { vendor: "E2E intruder", amount: "1", cadence: "monthly", startDate: TODAY }],
        ["POST", `${P}/subs/${monthlyId}/paid`, {}],
        ["POST", `${P}/invites`, { name: "Intruder", role: "owner" }],
        ["PATCH", `${P}/members/${kC.account}`, { role: "owner" }],
        ["POST", `${P}/members/${kB.account}/payout`, { address: kC.account }],
        ["DELETE", `${P}/members/${kB.account}`],
        ["DELETE", P],
      ];
      for (const [method, path, body] of probes) {
        const r = await http(method, path, { token: C.token, body, raw: path.includes(".csv") });
        expectStatus(`C ${method} ${path.replace(P, "biz/:id")} -> 403/404`, r, [403, 404]);
      }
      const used = await http("POST", `/api/v1/invites/${encodeURIComponent(usedCode)}/accept`, { token: C.token, body: { name: "Intruder C" } });
      expectStatus("C cannot accept B's used invite", used, [400, 403, 404, 409, 410]);

      const inv2 = await http("POST", `${P}/invites`, { token: A.token, body: { name: "E2E Revoked", role: "employee" } });
      const code2 = inv2.json?.code;
      if (check("A creates a second invite", ok2xx(inv2) && code2, desc(inv2), inv2)) {
        expectStatus("A revokes it", await http("DELETE", `${P}/invites/${encodeURIComponent(code2)}`, { token: A.token }), "2xx");
        expectStatus("C reads the revoked invite -> 404", await http("GET", `/api/v1/invites/${encodeURIComponent(code2)}`, { token: C.token }), [404, 410]);
        expectStatus("C cannot accept the revoked invite", await http("POST", `/api/v1/invites/${encodeURIComponent(code2)}/accept`, { token: C.token, body: { name: "Intruder C" } }), [400, 403, 404, 409, 410]);
      }
      const meC = await http("GET", "/api/v1/me", { token: C.token });
      check("C /me still has no membership in the business", ok2xx(meC) && !(listOf(meC.json?.memberships) || []).some((m) => m.bizId === bizId), desc(meC), meC);
      const g = await http("GET", P, { token: A.token });
      check("business untouched by C (name unchanged)", g.json?.business?.name === bizName, desc(g), g);
      const ml = await http("GET", `${P}/members`, { token: A.token });
      const accts = (listOf(ml.json, "members") || []).map((m) => m.accountId);
      check("members are exactly A and B", accts.length === 2 && accts.includes(kA.account) && accts.includes(kB.account), `members: ${accts.join(", ")}`, ml);
    }

    // ---------------------------------------------------------- 8
    step("last owner, bad tokens, wrong key, unknown business");
    {
      expectStatus("A removes the last owner (self) -> 409", await http("DELETE", `${P}/members/${kA.account}`, { token: A.token }), 409);
      expectStatus("no token -> 401", await http("GET", "/api/v1/me"), 401);
      expectStatus("invalid token -> 401", await http("GET", "/api/v1/me", { token: "not-a-real-token" }), 401);
      // Tamper: C's token with its payload rewritten to claim A's account, C's signature kept.
      const parts = C.token.split(".");
      let forged = null;
      try {
        const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
        if (parts.length === 2 && payload && "acct" in payload) forged = Buffer.from(JSON.stringify({ ...payload, acct: kA.account })).toString("base64url") + "." + parts[1];
      } catch { forged = null; }
      if (!forged) { note("token is not base64url(json{acct,...}).sig as documented; tampering the signature instead"); const s = parts[parts.length - 1]; const i = Math.floor(s.length / 2); forged = [...parts.slice(0, -1), s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1)].join("."); }
      expectStatus("tampered token (C's signature, payload says A) -> 401", await http("GET", "/api/v1/me", { token: forged }), 401);
      expectStatus("tampered token on a biz route -> 401", await http("GET", P, { token: forged }), 401);

      // Wrong key: claim A's account but sign with C's key. The key is real but is not on A's account.
      const c = await challengeAndSign(NET, kC, { accountId: kA.account });
      if (c.error) fail("sign-in with a key that is not on the account -> 401", c.error, c.res);
      else expectStatus("sign-in as A with C's key -> 401", await http("POST", "/api/auth/verify", { body: c.body }), [400, 401, 403]);

      expectStatus("A GET an unknown business -> 404", await http("GET", "/api/v1/biz/e2e-no-such-biz-000", { token: A.token }), 404);
    }

    // ---------------------------------------------------------- 9
    step("ask");
    {
      const r = await http("POST", `${P}/ask`, { token: A.token, body: { question: "what's due this week" }, timeout: 90000 });
      const answer = typeof r.json === "string" ? r.json : r.json?.answer ?? r.json?.text ?? r.json?.reply ?? r.text;
      const s = typeof answer === "string" ? answer : JSON.stringify(answer);
      console.log(`      answer: ${clip(String(s), 300)}`);
      check(`"what's due this week" mentions the bill (${billVendor}, 75.25, due ${billDue})`, ok2xx(r) && (s.includes(billVendor) || /75\.25/.test(s)), desc(r), r);
    }

    // ---------------------------------------------------------- 10
    step("persistence: A signs in again");
    {
      const A2 = await signIn(NET, kA, "A again");
      if (A2) {
        check("fresh token differs from the first", A2.token !== A.token, "same token returned");
        const me = await http("GET", "/api/v1/me", { token: A2.token });
        check("A /me (fresh token) still lists the business", (listOf(me.json?.memberships) || []).some((m) => m.bizId === bizId && m.role === "owner"), desc(me), me);
        const subs = await http("GET", `${P}/subs`, { token: A2.token });
        const sl = listOf(subs.json, "subs", "subscriptions") || [];
        check("both subs still there; monthly nextDueDate 2026-03-31", sl.length === 2 && sl.find((s) => s.id === monthlyId)?.nextDueDate === "2026-03-31" && sl.some((s) => s.id === yearlyId), desc(subs), subs);
        const bills = await http("GET", `${P}/bills`, { token: A2.token });
        check("bill still there", (listOf(bills.json, "bills") || []).some((b) => b.id === billId), desc(bills), bills);
        const mem = await http("GET", `${P}/members`, { token: A2.token });
        check("B still a member with the approved payout", (listOf(mem.json, "members") || []).some((m) => m.accountId === kB.account && m.payout?.address === kC.account), desc(mem), mem);
        A = A2;
      }
    }

    // ---------------------------------------------------------- 11
    step("cleanup: A deletes the business");
    {
      const d = await http("DELETE", P, { token: A.token });
      if (expectStatus("A deletes the business", d, "2xx")) deleted = true;
      expectStatus("the business is gone (404)", await http("GET", P, { token: A.token }), 404);
      const meB = await http("GET", "/api/v1/me", { token: B.token });
      check("B's memberships no longer list it", ok2xx(meB) && !(listOf(meB.json?.memberships) || []).some((m) => m.bizId === bizId), desc(meB), meB);
      const meA = await http("GET", "/api/v1/me", { token: A.token });
      check("A's memberships no longer list it", ok2xx(meA) && !(listOf(meA.json?.memberships) || []).some((m) => m.bizId === bizId), desc(meA), meA);
    }
  } catch (e) {
    if (e instanceof Abort) fail("run aborted", e.message);
    else fail("run crashed", e.stack || String(e));
  } finally {
    if (bizId && !deleted && A) {
      const d = await http("DELETE", `/api/v1/biz/${bizId}`, { token: A.token });
      console.log(`\n(cleanup) DELETE biz ${bizId} -> ${d.status}`);
    }
  }
}

async function checkPlaceholders(opts) {
  BASE = opts.base;
  step("no placeholders in /app");
  let r = await http("GET", "/app", { raw: true });
  // The local dashboard server (backend/server.mjs) serves the app page at "/", the hosted site at /app.
  if (r.status !== 200 && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE)) {
    note(`GET /app -> ${r.status} on the local server; the local app page is at "/", checking that instead`);
    r = await http("GET", "/", { raw: true });
  }
  const looksLikeApp = r.status === 200 && /<html/i.test(r.text) && /takara/i.test(r.text);
  const page = r.request.split(" ")[1];
  if (!check(`GET ${BASE}${page} -> 200 HTML page of the app (${r.text.length} bytes)`, looksLikeApp, `${r.request} -> ${r.status} ${clip(r.text, 200)}`, r)) return;
  for (const m of PLACEHOLDER_MARKERS) {
    const i = r.text.indexOf(m);
    check(`${page} has no "${m}"`, i < 0, `found at offset ${i}: ...${r.text.slice(Math.max(0, i - 60), i + 60).replace(/\s+/g, " ")}...`);
  }
}

// ------------------------------------------------------------------ main
const opts = (() => { try { return parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); } })();
if (opts.selfTest) selfTest(opts);
else {
  await run(opts);
  if (opts.checkPlaceholders) await checkPlaceholders(opts);
}
console.log(`\n${passed} passed, ${failed} failed${notes ? `, ${notes} notes` : ""}`);
if (failures.length) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`- [step ${f.step}] ${f.label}\n    ${f.request ? `request:  ${f.request}\n    response: ${f.status} ${f.response}` : f.reason}`);
}
process.exit(failed ? 1 : 0);
