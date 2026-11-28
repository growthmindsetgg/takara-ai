// Takara AI business workspaces: records, validation, roles, date math, schedule, alerts, CSV,
// import and the read-only "ask" answerer, plus the HTTP router for /api/auth/* and /api/v1/*.
// Contract: docs/workspace-api.md. Workspace data is private and never goes on chain.
//
// Storage layout (see "Deviations" in the contract): one document per business holding its
// business record, members, subscriptions, bills, open invites and activity log, so every change
// to a business is one conditional write. Plus an account index per (network, account), and a
// pointer per invite code. Authorization always comes from the business document; the account
// index is only a lookup.
import { createHash, randomBytes } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createFileStore, createBlobStore, encrypted, update } from "./store.mjs";
import { httpError, sessionSecret, isProduction, signSession, readSession, createChallenge, verifyChallenge, rpcKeyCheck, validAccountId, strictKeys } from "./auth.mjs";
import { view } from "./networks.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const fail = (status, code, message) => { throw httpError(status, code, message); };

// ================================================================== dates (YYYY-MM-DD, no time zones)
const pad = (n) => String(n).padStart(2, "0");
export const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1970 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return { y, m: mo, d };
}
const fmt = ({ y, m, d }) => `${y}-${pad(m)}-${pad(d)}`;
const toDays = (s) => { const { y, m, d } = parseDate(s); return Date.UTC(y, m - 1, d) / 86400000; };
const fromDays = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
export const addDays = (s, n) => fromDays(toDays(s) + n);
export const diffDays = (a, b) => toDays(b) - toDays(a);
const STEP = { weekly: { days: 7 }, biweekly: { days: 14 }, monthly: { months: 1 }, quarterly: { months: 3 }, yearly: { months: 12 } };

function addMonthsAnchored(s, k, anchor) {
  const { y, m } = parseDate(s);
  const t = y * 12 + (m - 1) + k;
  const ny = Math.floor(t / 12), nm = (t % 12) + 1;
  return fmt({ y: ny, m: nm, d: Math.min(anchor, daysInMonth(ny, nm)) });
}
/** The anchor day for stepping from `date`: the start date's day when `date` is on that anchor (clamped), else date's own day. */
function anchorFor(date, start) {
  const sd = (parseDate(start) ?? parseDate(date)).d;
  const { y, m, d } = parseDate(date);
  return d === Math.min(sd, daysInMonth(y, m)) ? sd : d;
}
/** One cycle after `date`, keeping the anchor day of `start` (Jan 31 -> Feb 28 -> Mar 31). */
export function advance(date, cadence, start = date) {
  const st = STEP[cadence];
  if (!st) throw new Error(`unknown cadence ${cadence}`);
  return st.days ? addDays(date, st.days) : addMonthsAnchored(date, st.months, anchorFor(date, start));
}
/** First cycle date on or after `today`, stepping from `start` on its anchor. */
export function firstOnOrAfter(start, cadence, today) {
  if (start >= today) return start;
  const st = STEP[cadence];
  if (st.days) return addDays(start, Math.ceil(diffDays(start, today) / st.days) * st.days);
  const a = parseDate(start), b = parseDate(today);
  let k = Math.max(0, Math.floor((b.y * 12 + b.m - (a.y * 12 + a.m)) / st.months) * st.months);
  let d = addMonthsAnchored(start, k, a.d);
  while (d < today) { k += st.months; d = addMonthsAnchored(start, k, a.d); }
  return d;
}
/** Today's date in an IANA time zone. */
export function todayIn(tz, nowMs = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function canonicalTz(tz) {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone; } catch { return null; }
}
const endOfMonth = (s) => { const { y, m } = parseDate(s); return fmt({ y, m, d: daysInMonth(y, m) }); };

// ================================================================== money (decimal strings, 6 dp)
const MICRO = 1000000n;
const toMicro = (s) => { const [i, f = ""] = String(s).split("."); return BigInt(i) * MICRO + BigInt((f + "000000").slice(0, 6)); };
const fromMicro = (n) => { const f = (n % MICRO).toString().padStart(6, "0").replace(/0+$/, ""); return f ? `${n / MICRO}.${f}` : `${n / MICRO}`; };
/** Canonical decimal string for 0 < amount <= 1e9 with up to 6 decimals, or null. */
export function parseAmount(x) {
  const s = typeof x === "number" && Number.isFinite(x) ? String(x) : typeof x === "string" ? x.trim() : null;
  if (!s || !/^\d{1,10}(\.\d{1,6})?$/.test(s)) return null;
  const n = toMicro(s);
  return n > 0n && n <= 1000000000n * MICRO ? fromMicro(n) : null;
}
/** "1,234.50 USDC" from micro-units, rounded to cents. */
export function money(micro, cur = "USDC") {
  const neg = micro < 0n; if (neg) micro = -micro;
  const cents = (micro + 5000n) / 10000n;
  return `${neg ? "-" : ""}${(cents / 100n).toLocaleString("en-US")}.${pad(Number(cents % 100n))} ${cur}`;
}
/** A stored amount as written, with thousands separators and at least 2 decimals ("0.000001 USDC" stays exact). */
function fmtAmt(a, cur = "USDC") {
  const [i, f = ""] = String(a).split(".");
  return `${BigInt(i).toLocaleString("en-US")}.${f.padEnd(2, "0")} ${cur}`;
}
const PER_YEAR = { weekly: 52n, biweekly: 26n, monthly: 12n, quarterly: 4n, yearly: 1n };
const div12 = (n) => (n + 6n) / 12n;

// ================================================================== validation
const ROLES = ["owner", "admin", "signer", "employee"];
const FIN = ["owner", "admin", "signer"]; // see all money records
const MANAGE = ["owner", "admin"];
const SUB_CADENCES = ["weekly", "monthly", "quarterly", "yearly"];
const PAY_CADENCES = ["weekly", "biweekly", "monthly"];
const INVITE_TTL_MS = 7 * 86400000;
const LIMITS = { members: 500, subs: 1000, bills: 2000, invites: 100, log: 500, bizPerAccount: 50, importRows: 500 };

const vName = (v, field = "name") => {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (s.length < 1 || s.length > 80 || /[\u0000-\u001f]/.test(s)) fail(400, "bad_" + field, `${field} must be 1 to 80 characters`);
  return s;
};
const vText = (v, field, max) => {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || v.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)) fail(400, "bad_" + field, `${field} must be text up to ${max} characters`);
  return v.trim() || null;
};
const vAmount = (v, field = "amount") => parseAmount(v) ?? fail(400, "bad_" + field, `${field} must be a number greater than 0 and at most 1000000000, with up to 6 decimals`);
// Strings only: parseDate(String(["2026-01-01"])) would pass and store an array that later breaks sorting.
const vDate = (v, field) => (typeof v === "string" && parseDate(v) ? v : fail(400, "bad_" + field, `${field} must be a real date, YYYY-MM-DD`));
const vEnum = (v, list, field) => (list.includes(v) ? v : fail(400, "bad_" + field, `${field} must be one of: ${list.join(", ")}`));
const vAccount = (net, v, field = "accountId") => (validAccountId(net, v) ? v : fail(400, "bad_" + field, `${field} must be a valid NEAR ${net} account (name.${net === "mainnet" ? "near" : "testnet"} or a 64-character implicit account)`));
const vEmail = (v) => {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) fail(400, "bad_email", "email doesn't look like an email address");
  return v.trim();
};
const vTz = (v) => canonicalTz(v) ?? fail(400, "bad_timezone", "timezone must be an IANA time zone, for example Europe/Berlin");
const vCountry = (v) => vText(v, "country", 56);
// Emergency fund goal, in days of planned costs: a whole number 0 to 730. null or 0 clears it. Numbers only, so [30] or "30" is refused.
const vReserveDays = (v) => (v === null ? null : typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 730 ? v : fail(400, "bad_reserveTargetDays", "reserveTargetDays must be a whole number of days from 0 to 730, or null"));
const vRemind = (v) => (v == null || v === "" ? 7 : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 90 ? Number(v) : fail(400, "bad_remindDays", "remindDays must be a whole number from 0 to 90"));
const vTx = (v) => {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(v)) fail(400, "bad_tx", "tx must be a transaction hash or payment reference");
  return v;
};
const vPay = (v, existing) => {
  if (v === null) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(400, "bad_pay", "pay must be { amount, cadence, nextDate } or null");
  strictKeys(v, ["amount", "cadence", "nextDate"]);
  const m = { ...(existing || {}), ...v };
  return { amount: vAmount(m.amount, "pay.amount"), cadence: vEnum(m.cadence, PAY_CADENCES, "pay.cadence"), nextDate: vDate(m.nextDate, "pay.nextDate") };
};
const isoNow = (nowMs) => new Date(nowMs).toISOString();
const newId = (p) => p + randomBytes(9).toString("base64url");
const sha = (s) => createHash("sha256").update(s).digest("hex");

// ================================================================== records
const bizKey = (id) => `ws/biz/${id}.json`;
const acctKey = (net, acct) => `ws/acct/${net}/${acct}.json`;
const inviteKey = (code) => `ws/invite/${sha(code)}.json`;

function log(doc, actor, action, summary, nowMs) {
  doc.log.unshift({ at: isoNow(nowMs), actor, action, summary });
  if (doc.log.length > LIMITS.log) doc.log.length = LIMITS.log;
}

/** Who asked for a pending payout change: requestedBy, else the member (requests made before requestedBy existed were their own). */
const requesterOf = (m) => m.payoutPending?.requestedBy ?? m.accountId;
const nameOf = (doc, acct) => doc.members.find((x) => x.accountId === acct)?.name ?? acct;
/** Can `who` decide on m's pending payout change? An owner, admin or signer who is neither the requester nor the member;
 *  if nobody like that exists, an owner. */
function canDecidePayout(doc, m, who) {
  const req = requesterOf(m);
  const eligible = (x) => FIN.includes(x.role) && x.accountId !== req && x.accountId !== m.accountId;
  return eligible(who) || (who.role === "owner" && !doc.members.some(eligible));
}
function payoutPendingText(doc, m, me) {
  const req = requesterOf(m), addr = m.payoutPending.address;
  if (m.accountId === me.accountId) return req === me.accountId ? `Your payout address change to ${addr} is waiting for approval.` : `${nameOf(doc, req)} asked to change your payout address to ${addr}. It's waiting for approval.`;
  if (req === me.accountId) return `You asked to change ${m.name}'s payout address to ${addr}. It's waiting for another owner, admin or signer to approve it.`;
  const who = req === m.accountId ? `${m.name} asked to change their payout address` : `${nameOf(doc, req)} asked to change ${m.name}'s payout address`;
  return `${who} to ${addr}. ${canDecidePayout(doc, m, me) ? "Approve or reject it." : "Another owner, admin or signer approves it."}`;
}

function payNext(pay, today) {
  return pay ? firstOnOrAfter(pay.nextDate, pay.cadence, today) : null;
}
/** Member as returned: a stored pay date in the past rolls forward to the next pay day. */
function memberOut(m, today) {
  const o = structuredClone(m);
  if (o.pay) o.pay.nextDate = payNext(m.pay, today);
  return o;
}
function bizOut(b, role) {
  if (role === "employee") return { id: b.id, name: b.name, network: b.network, currency: b.currency, timezone: b.timezone };
  return b;
}
/** An invite code is a bearer credential for its role: only owners may see the code of an owner invite. */
const canSeeInviteCode = (me, inv) => inv.role !== "owner" || me.role === "owner";
const subEnded = (s, today) => !!s.endDate && (s.nextDueDate > s.endDate || s.endDate < today);
const subLive = (s, today) => s.status === "active" && !subEnded(s, today);

function cleanSub(body, base, today, { create }) {
  strictKeys(body, ["vendor", "amount", "currency", "cadence", "startDate", "nextDueDate", "endDate", "category", "payTo", "remindDays", "notes"]);
  const s = { ...base };
  const has = (k) => body[k] !== undefined;
  if (create || has("vendor")) s.vendor = vName(body.vendor, "vendor");
  if (create || has("amount")) s.amount = vAmount(body.amount);
  if (has("currency") && body.currency !== "USDC") fail(400, "bad_currency", "subscriptions are in USDC");
  s.currency = "USDC";
  if (create || has("cadence")) s.cadence = vEnum(body.cadence ?? (create ? "monthly" : undefined), SUB_CADENCES, "cadence");
  if (create || has("startDate")) s.startDate = body.startDate == null || body.startDate === "" ? (create ? today : fail(400, "bad_startDate", "startDate is required")) : vDate(body.startDate, "startDate");
  if (has("nextDueDate") && body.nextDueDate !== "" && body.nextDueDate != null) s.nextDueDate = vDate(body.nextDueDate, "nextDueDate");
  else if (create) s.nextDueDate = s.startDate; // advances only when a cycle is marked paid
  else if (has("startDate") && s.nextDueDate < s.startDate) s.nextDueDate = s.startDate;
  if (has("endDate")) { if (body.endDate == null || body.endDate === "") delete s.endDate; else s.endDate = vDate(body.endDate, "endDate"); }
  for (const [k, max] of [["category", 40], ["payTo", 100], ["notes", 500]]) {
    if (has(k)) { const v = vText(body[k], k, max); if (v == null) delete s[k]; else s[k] = v; }
  }
  if (create || has("remindDays")) s.remindDays = vRemind(body.remindDays);
  if (s.nextDueDate < s.startDate) fail(400, "bad_nextDueDate", "nextDueDate can't be before startDate");
  if (s.endDate && s.endDate < s.startDate) fail(400, "bad_endDate", "endDate can't be before startDate");
  return s;
}

function cleanBill(body, base, { create }) {
  strictKeys(body, create ? ["vendor", "amount", "currency", "dueDate", "notes"] : ["vendor", "amount", "currency", "dueDate", "notes", "status"]);
  const b = { ...base };
  const has = (k) => body[k] !== undefined;
  if (create || has("vendor")) b.vendor = vName(body.vendor, "vendor");
  if (create || has("amount")) b.amount = vAmount(body.amount);
  if (create || has("currency")) b.currency = body.currency == null || body.currency === "" ? "USDC" : typeof body.currency === "string" && /^[A-Z]{3,6}$/.test(body.currency) ? body.currency : fail(400, "bad_currency", "currency must be a code such as USDC");
  if (create || has("dueDate")) b.dueDate = vDate(body.dueDate, "dueDate");
  if (has("notes")) { const v = vText(body.notes, "notes", 500); if (v == null) delete b.notes; else b.notes = v; }
  if (has("status")) {
    if (b.status === "paid") fail(409, "bill_paid", "This bill is already paid.");
    b.status = vEnum(body.status, ["open", "cancelled"], "status");
  }
  return b;
}

// ================================================================== schedule, alerts, ask
export function schedule(doc, me, today, days = 60) {
  const end = addDays(today, days);
  const out = [];
  const fin = FIN.includes(me.role);
  if (fin) {
    for (const s of doc.subs) {
      if (s.status !== "active" || subEnded(s, today)) continue;
      // Overdue: listed once at its nextDueDate, not once per missed cycle; later cycles follow once it's paid.
      if (s.nextDueDate < today) { out.push({ date: s.nextDueDate, kind: "sub", id: s.id, name: s.vendor, amount: s.amount, overdue: true }); continue; }
      let d = s.nextDueDate;
      for (let i = 0; i < 400 && d <= end && (!s.endDate || d <= s.endDate); i++) {
        out.push({ date: d, kind: "sub", id: s.id, name: s.vendor, amount: s.amount, overdue: false });
        d = advance(d, s.cadence, s.startDate);
      }
    }
    for (const b of doc.bills) if (b.status === "open" && b.dueDate <= end) out.push({ date: b.dueDate, kind: "bill", id: b.id, name: b.vendor, amount: b.amount, overdue: b.dueDate < today });
  }
  for (const m of fin ? doc.members : doc.members.filter((x) => x.accountId === me.accountId)) {
    if (!m.pay) continue;
    let d = payNext(m.pay, today);
    for (let i = 0; i < 400 && d <= end; i++) {
      out.push({ date: d, kind: "pay", id: m.accountId, name: m.name, amount: m.pay.amount, overdue: false });
      d = advance(d, m.pay.cadence, m.pay.nextDate);
    }
  }
  const order = { bill: 0, sub: 1, pay: 2 };
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : order[a.kind] - order[b.kind] || a.name.localeCompare(b.name)));
}

export function alerts(doc, me, today, nowMs) {
  const out = [];
  const add = (a) => out.push({ date: null, amount: null, ...a });
  const fin = FIN.includes(me.role);
  if (fin) {
    for (const s of doc.subs) {
      if (s.status !== "active") continue;
      const ended = subEnded(s, today);
      if (!ended && s.nextDueDate < today) add({ kind: "overdue", type: "sub", id: s.id, name: s.vendor, date: s.nextDueDate, amount: s.amount, message: `${s.vendor} was due ${s.nextDueDate} (${fmtAmt(s.amount)}) and isn't marked paid.` });
      else if (!ended && diffDays(today, s.nextDueDate) <= s.remindDays) add({ kind: "due", type: "sub", id: s.id, name: s.vendor, date: s.nextDueDate, amount: s.amount, message: `${s.vendor} is due ${s.nextDueDate === today ? "today" : s.nextDueDate} (${fmtAmt(s.amount)}).` });
      if (s.endDate && s.endDate >= today && diffDays(today, s.endDate) <= 14) add({ kind: "ending", type: "sub", id: s.id, name: s.vendor, date: s.endDate, amount: s.amount, message: `${s.vendor} ends ${s.endDate}.` });
    }
    for (const b of doc.bills) {
      if (b.status !== "open") continue;
      if (b.dueDate < today) add({ kind: "overdue", type: "bill", id: b.id, name: b.vendor, date: b.dueDate, amount: b.amount, message: `Bill from ${b.vendor} was due ${b.dueDate} (${fmtAmt(b.amount, b.currency)}).` });
      else if (diffDays(today, b.dueDate) <= 7) add({ kind: "due", type: "bill", id: b.id, name: b.vendor, date: b.dueDate, amount: b.amount, message: `Bill from ${b.vendor} is due ${b.dueDate === today ? "today" : b.dueDate} (${fmtAmt(b.amount, b.currency)}).` });
    }
    for (const m of doc.members) {
      if (!m.payoutPending) continue;
      add({ kind: "payout_pending", type: "member", id: m.accountId, name: m.name, date: m.payoutPending.requestedAt.slice(0, 10), message: payoutPendingText(doc, m, me) });
    }
    if (MANAGE.includes(me.role)) {
      for (const i of doc.invites) {
        if (Date.parse(i.expiresAt) <= nowMs) continue;
        add({ kind: "invite_open", type: "invite", id: canSeeInviteCode(me, i) ? i.code : null, name: i.name, date: i.expiresAt.slice(0, 10), message: `Invite for ${i.name} (${i.role}) hasn't been accepted yet. It expires ${i.expiresAt.slice(0, 10)}.` });
      }
    }
  } else {
    const m = doc.members.find((x) => x.accountId === me.accountId);
    if (m.payoutPending) add({ kind: "payout_pending", type: "member", id: m.accountId, name: m.name, date: m.payoutPending.requestedAt.slice(0, 10), message: payoutPendingText(doc, m, me) });
    const next = payNext(m.pay, today);
    if (next && diffDays(today, next) <= 7) add({ kind: "pay_upcoming", type: "member", id: m.accountId, name: m.name, date: next, amount: m.pay.amount, message: `Your next pay day is ${next === today ? "today" : next} (${fmtAmt(m.pay.amount)}).` });
  }
  const rank = { overdue: 0, payout_pending: 1, due: 2, pay_upcoming: 2, ending: 3, invite_open: 4 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || String(a.date).localeCompare(String(b.date)));
}

const list = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const plural = (n, w) => `${n} ${n === 1 ? w : w === "person" ? "people" : w + "s"}`;
const when = (d, today) => (d === today ? "today" : d === addDays(today, 1) ? "tomorrow" : d);

/** Deterministic, read-only answers over this workspace's data. No LLM, no actions. */
export function ask(doc, me, question, today) {
  const q = String(question || "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  const HELP = "Try: \"what's due this week\", \"how much do subscriptions cost per month\", \"when is <vendor> due\", \"who's on payroll\" or \"what is overdue\".";
  if (!q) return { answer: `Ask me about this workspace. ${HELP}` };
  const self = doc.members.find((x) => x.accountId === me.accountId);

  if (!FIN.includes(me.role)) {
    if (/\b(pay|paid|payday|salary|wage|wages|payout|address|money)\b/.test(q)) {
      const parts = [];
      const next = payNext(self.pay, today);
      parts.push(next ? `Your next pay day is ${when(next, today)}: ${fmtAmt(self.pay.amount)}, paid ${self.pay.cadence}.` : "No pay schedule is set for you in this workspace yet.");
      if (self.payout) parts.push(`Your payout address is ${self.payout.address}.`);
      if (self.payoutPending) parts.push(payoutPendingText(doc, self, me));
      return { answer: parts.join(" "), items: next ? [{ date: next, kind: "pay", id: self.accountId, name: self.name, amount: self.pay.amount }] : [] };
    }
    return { answer: "I can answer questions about your own pay and payout address. Everything else in this workspace is visible to owners, admins and signers." };
  }

  const sched = (days) => schedule(doc, me, today, days);
  const lines = (items) => items.map((x) => `${when(x.date, today)}: ${x.name} ${x.kind === "pay" ? "(pay) " : ""}${fmtAmt(x.amount)}`);

  // overdue
  if (/\b(overdue|late|past due|missed|unpaid)\b/.test(q)) {
    const items = [
      ...doc.subs.filter((s) => s.status === "active" && !subEnded(s, today) && s.nextDueDate < today).map((s) => ({ date: s.nextDueDate, kind: "sub", id: s.id, name: s.vendor, amount: s.amount })),
      ...doc.bills.filter((b) => b.status === "open" && b.dueDate < today).map((b) => ({ date: b.dueDate, kind: "bill", id: b.id, name: b.vendor, amount: b.amount })),
    ].sort((a, b) => a.date.localeCompare(b.date));
    if (!items.length) return { answer: "Nothing is overdue.", items };
    const total = items.reduce((t, x) => t + toMicro(x.amount), 0n);
    return { answer: `${plural(items.length, "payment")} overdue, ${money(total)} in total: ${list(lines(items))}.`, items };
  }

  // a named vendor or person ("when is Figma due", "when is Ana paid")
  const names = [
    ...doc.subs.filter((s) => s.status === "active").map((s) => ({ n: s.vendor, s })),
    ...doc.bills.filter((b) => b.status === "open").map((b) => ({ n: b.vendor, b })),
    ...doc.members.filter((m) => m.pay).map((m) => ({ n: m.name, m })),
  ].filter((x) => x.n.length >= 2);
  const esc = (s) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hit = names.filter((x) => new RegExp(`(^|[^a-z0-9])${esc(x.n)}([^a-z0-9]|$)`).test(q)).sort((a, b) => b.n.length - a.n.length)[0];
  const windowWords = /\b(today|tomorrow|this week|next week|this month|next month|next \d+ days|upcoming|coming up)\b/.test(q);
  if (hit && (/\b(when|next|due|date|paid|pay|renew|renews|cost|much)\b/.test(q) || !windowWords)) {
    if (hit.s) {
      const s = hit.s;
      if (subEnded(s, today)) return { answer: `${s.vendor} ended on ${s.endDate}; nothing more is due.`, items: [] };
      const late = s.nextDueDate < today ? " It's overdue." : "";
      return { answer: `${s.vendor} is next due ${when(s.nextDueDate, today)}: ${fmtAmt(s.amount)}, billed ${s.cadence}${s.endDate ? `, until ${s.endDate}` : ""}.${late}`, items: [{ date: s.nextDueDate, kind: "sub", id: s.id, name: s.vendor, amount: s.amount }] };
    }
    if (hit.b) {
      const b = hit.b;
      return { answer: `The bill from ${b.vendor} is due ${when(b.dueDate, today)}: ${fmtAmt(b.amount, b.currency)}.${b.dueDate < today ? " It's overdue." : ""}`, items: [{ date: b.dueDate, kind: "bill", id: b.id, name: b.vendor, amount: b.amount }] };
    }
    const m = hit.m, next = payNext(m.pay, today);
    return { answer: `${m.name} is next paid ${when(next, today)}: ${fmtAmt(m.pay.amount)}, ${m.pay.cadence}.`, items: [{ date: next, kind: "pay", id: m.accountId, name: m.name, amount: m.pay.amount }] };
  }

  // subscription cost
  if (/\b(subscriptions?|subs|recurring|saas|software)\b/.test(q) && /\b(cost|costs|spend|spending|how much|total|month|monthly|year|yearly|annual|annually|burn)\b/.test(q)) {
    const live = doc.subs.filter((s) => subLive(s, today));
    if (!live.length) return { answer: "There are no active subscriptions.", items: [] };
    const perYear = live.reduce((t, s) => t + toMicro(s.amount) * PER_YEAR[s.cadence], 0n);
    const yearly = /\b(year|yearly|annual|annually)\b/.test(q);
    const top = [...live].sort((a, b) => Number(toMicro(b.amount) * PER_YEAR[b.cadence] - toMicro(a.amount) * PER_YEAR[a.cadence])).slice(0, 3).map((s) => `${s.vendor} ${money(div12(toMicro(s.amount) * PER_YEAR[s.cadence]))}/month`);
    return {
      answer: yearly
        ? `${plural(live.length, "active subscription")} ${live.length === 1 ? "costs" : "cost"} ${money(perYear)} per year (${money(div12(perYear))} per month). Largest: ${list(top)}.`
        : `${plural(live.length, "active subscription")} ${live.length === 1 ? "costs" : "cost"} ${money(div12(perYear))} per month (${money(perYear)} per year). Largest: ${list(top)}.`,
      items: live.map((s) => ({ date: s.nextDueDate, kind: "sub", id: s.id, name: s.vendor, amount: s.amount })),
    };
  }

  // what's due in a window
  if (/\b(due|owe|upcoming|coming up|pay|payments?|bills?)\b/.test(q) && (windowWords || /\bdue\b/.test(q))) {
    let from = today, to = addDays(today, 6), label = "in the next 7 days";
    const n = /\bnext (\d+) days\b/.exec(q);
    if (/\btoday\b/.test(q)) { to = today; label = "today"; }
    else if (/\btomorrow\b/.test(q)) { from = to = addDays(today, 1); label = "tomorrow"; }
    else if (/\bnext week\b/.test(q)) { from = addDays(today, 7); to = addDays(today, 13); label = `from ${from} to ${to}`; }
    else if (/\bthis month\b/.test(q)) { to = endOfMonth(today); label = `by the end of the month (${to})`; }
    else if (/\bnext month\b/.test(q)) { from = addDays(endOfMonth(today), 1); to = endOfMonth(from); label = `next month (${from} to ${to})`; }
    else if (n) { const d = Math.min(366, Math.max(1, +n[1])); to = addDays(today, d - 1); label = `in the next ${d} days`; }
    else if (/\b(upcoming|coming up)\b/.test(q)) { to = addDays(today, 29); label = "in the next 30 days"; }
    const all = sched(diffDays(today, to));
    const late = all.filter((x) => x.overdue);
    const items = all.filter((x) => !x.overdue && x.date >= from && x.date <= to);
    const lead = late.length ? `${late.length} overdue: ${list(late.map((x) => `${x.name} ${fmtAmt(x.amount)}, due since ${x.date}`))}. ` : "";
    if (!items.length) return { answer: `${lead}${late.length ? "Nothing else" : "Nothing"} is due ${label}.`, items: late };
    const total = items.reduce((t, x) => t + toMicro(x.amount), 0n);
    return { answer: `${lead}${plural(items.length, "payment")} due ${label}, ${money(total)} in total: ${list(lines(items))}.`, items: [...late, ...items] };
  }

  // payroll
  if (/\b(payroll|salary|salaries|wages|employees|staff|team|who('s| is)? (on|paid|gets paid))\b/.test(q)) {
    const paid = doc.members.filter((m) => m.pay);
    if (!paid.length) return { answer: `No one has a pay schedule yet. The team has ${plural(doc.members.length, "member")}.`, items: [] };
    const perYear = paid.reduce((t, m) => t + toMicro(m.pay.amount) * PER_YEAR[m.pay.cadence], 0n);
    const items = paid.map((m) => ({ date: payNext(m.pay, today), kind: "pay", id: m.accountId, name: m.name, amount: m.pay.amount }));
    return { answer: `${plural(paid.length, "person")} on payroll, about ${money(div12(perYear))} per month: ${list(paid.map((m) => `${m.name} (${fmtAmt(m.pay.amount)} ${m.pay.cadence}, next ${payNext(m.pay, today)})`))}.`, items };
  }

  // pending payout changes
  if (/\b(pending|approve|approval|payout)\b/.test(q)) {
    const p = doc.members.filter((m) => m.payoutPending);
    if (!p.length) return { answer: "No payout address changes are waiting for approval.", items: [] };
    return { answer: `${plural(p.length, "payout address change")} waiting for approval: ${list(p.map((m) => `${m.name} to ${m.payoutPending.address}`))}.`, items: [] };
  }

  // open bills
  if (/\bbills?\b/.test(q)) {
    const open = doc.bills.filter((b) => b.status === "open").sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (!open.length) return { answer: "There are no open bills.", items: [] };
    return { answer: `${plural(open.length, "open bill")}: ${list(open.map((b) => `${b.vendor} ${fmtAmt(b.amount, b.currency)} due ${when(b.dueDate, today)}`))}.`, items: open.map((b) => ({ date: b.dueDate, kind: "bill", id: b.id, name: b.vendor, amount: b.amount })) };
  }

  return { answer: `I don't know that from this workspace's data. ${HELP}` };
}

// ================================================================== CSV
const csvCell = (v) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // no formula injection in spreadsheets
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(cols, rows) {
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n") + "\r\n";
}
const CSV = {
  subs: { cols: ["id", "vendor", "amount", "currency", "cadence", "startDate", "nextDueDate", "endDate", "status", "category", "payTo", "remindDays", "notes"], rows: (d) => d.subs },
  bills: { cols: ["id", "vendor", "amount", "currency", "dueDate", "status", "paidAt", "paidTx", "notes"], rows: (d) => d.bills },
  members: {
    cols: ["accountId", "name", "email", "role", "status", "joinedAt", "payoutAddress", "payoutPending", "payAmount", "payCadence", "payNextDate"],
    rows: (d, today) => d.members.map((m) => ({ ...m, payoutAddress: m.payout?.address, payoutPending: m.payoutPending?.address, payAmount: m.pay?.amount, payCadence: m.pay?.cadence, payNextDate: payNext(m.pay, today) })),
  },
};

// ================================================================== import
const keyOf = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const IMPORT = {
  members: {
    map: { accountid: "accountId", account: "accountId", wallet: "accountId", nearaccount: "accountId", name: "name", fullname: "name", email: "email", role: "role", payamount: "payAmount", pay: "payAmount", amount: "payAmount", salary: "payAmount", paycadence: "payCadence", cadence: "payCadence", paynextdate: "payNextDate", nextdate: "payNextDate", nextpaydate: "payNextDate", payoutaddress: "payoutAddress", payout: "payoutAddress" },
    ignore: ["status", "joinedat", "payoutpending", "invitedby"],
  },
  subs: {
    map: { vendor: "vendor", name: "vendor", service: "vendor", amount: "amount", cost: "amount", price: "amount", currency: "currency", cadence: "cadence", frequency: "cadence", billing: "cadence", startdate: "startDate", start: "startDate", nextduedate: "nextDueDate", nextdue: "nextDueDate", duedate: "nextDueDate", enddate: "endDate", end: "endDate", category: "category", payto: "payTo", reminddays: "remindDays", notes: "notes", status: "status" },
    ignore: ["id", "createdat", "createdby", "cancelledat"],
  },
};
function normalizeRow(what, row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("row must be an object");
  const spec = IMPORT[what], out = {};
  for (const [k, v] of Object.entries(row)) {
    const kk = keyOf(k);
    if (spec.ignore.includes(kk)) continue;
    const canon = spec.map[kk];
    if (!canon) throw new Error(`unknown column "${String(k).slice(0, 40)}"`);
    const val = typeof v === "string" ? v.trim() : v;
    if (val === "" || val == null) continue;
    out[canon] = typeof val === "string" && ["cadence", "payCadence", "role", "currency"].includes(canon) ? (canon === "currency" ? val.toUpperCase() : val.toLowerCase()) : val;
  }
  return out;
}

// ================================================================== API
/**
 * createWorkspaceApi(opts) -> { handle({ method, path, query, headers, body, origin }) -> { status, json } | { status, text, type, headers } }
 *   path: "auth/challenge", "auth/verify" or "v1/<route>".
 *   opts.store       document store (default: from env, see defaultStore)
 *   opts.secret      session secret (default: TAKARA_SESSION_SECRET, or a dev fallback)
 *   opts.keyCheck    (network, accountId, publicKey) -> bool   (default: RPC view_access_key)
 *   opts.treasuryConfig (network, contract) -> get_config result (default: RPC view)
 *   opts.now         () -> epoch ms
 *   opts.appUrl      base URL of the app page for invite links (default: TAKARA_APP_URL, else <origin><appPath>)
 *   opts.appPath     "/app" (hosted) or "/" (local dashboard server)
 *   opts.writeLimit  writes per account per minute (default 60), kept per process
 */
export function createWorkspaceApi(opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const keyCheck = opts.keyCheck ?? rpcKeyCheck;
  const treasuryConfig = opts.treasuryConfig ?? ((net, contract) => view(net, contract, "get_config", {}));
  const writeLimit = opts.writeLimit ?? 60;
  let store = opts.store ?? null;
  const getStore = () => (store ??= defaultStore());
  const getSecret = () => opts.secret ?? sessionSecret().secret;
  const hits = new Map();
  const challengeLimit = opts.challengeLimit ?? 20;
  const ipHits = new Map();
  /** Per-instance limit on unauthenticated challenges: N per client IP per minute. */
  function ipLimit(ip) {
    const k = String(ip || "unknown"), t = now();
    let h = ipHits.get(k);
    if (!h || t - h.start >= 60000) { h = { start: t, n: 0 }; ipHits.set(k, h); }
    if (++h.n > challengeLimit) fail(429, "rate_limited", "Too many sign-in attempts from this network. Wait a minute and try again.");
    if (ipHits.size > 10000) for (const [kk, v] of ipHits) if (t - v.start >= 60000) ipHits.delete(kk);
  }

  function rateLimit(s) {
    const k = `${s.net}:${s.acct}`, t = now();
    let h = hits.get(k);
    if (!h || t - h.start >= 60000) { h = { start: t, n: 0 }; hits.set(k, h); }
    if (++h.n > writeLimit) fail(429, "rate_limited", "Too many changes in a minute. Wait a moment and try again.");
    if (hits.size > 10000) for (const [kk, v] of hits) if (t - v.start >= 60000) hits.delete(kk);
  }

  // ---------------------------------------------------------------- store helpers
  async function loadBiz(id) {
    if (!/^b_[A-Za-z0-9_-]{8,40}$/.test(id)) fail(404, "not_found", "No such business.");
    const r = await getStore().get(bizKey(id));
    if (!r) fail(404, "not_found", "No such business.");
    return r.value;
  }
  function access(doc, s, roles) {
    const me = doc.business.network === s.net ? doc.members.find((m) => m.accountId === s.acct) : null;
    if (!me) fail(403, "forbidden", "You're not a member of this business.");
    if (roles && !roles.includes(me.role)) fail(403, "forbidden", `Your role (${me.role}) can't do this.`);
    return me;
  }
  async function read(ctx, roles, fn) {
    const doc = await loadBiz(ctx.params.id);
    const me = access(doc, ctx.s, roles);
    return fn(doc, me, todayIn(doc.business.timezone, now()));
  }
  /** Read-modify-write one business document; fn mutates doc and returns the response. */
  async function mutate(ctx, roles, fn) {
    if (!/^b_[A-Za-z0-9_-]{8,40}$/.test(ctx.params.id)) fail(404, "not_found", "No such business.");
    let after = null;
    const result = await update(getStore(), bizKey(ctx.params.id), async (doc) => {
      if (!doc) fail(404, "not_found", "No such business.");
      const me = access(doc, ctx.s, roles);
      const r = await fn(doc, me, todayIn(doc.business.timezone, now()));
      after = r?.after ?? null;
      return { value: doc, result: r?.out ?? r };
    });
    if (after) await after();
    return result;
  }
  const indexSet = (net, acct, bizId, role) => update(getStore(), acctKey(net, acct), (l) => {
    const next = (l || []).filter((x) => x.bizId !== bizId);
    if (role) next.push({ bizId, role });
    return next.length ? { value: next } : l ? { value: null } : {};
  });
  async function memberships(s) {
    const idx = (await getStore().get(acctKey(s.net, s.acct)))?.value || [];
    const out = await Promise.all(idx.map(async ({ bizId }) => {
      try {
        const r = await getStore().get(bizKey(bizId));
        const m = r && r.value.business.network === s.net && r.value.members.find((x) => x.accountId === s.acct);
        return m ? { bizId, name: r.value.business.name, role: m.role } : null;
      } catch (e) { if (e.status === 500) throw e; return null; }
    }));
    return out.filter(Boolean);
  }
  const owners = (doc) => doc.members.filter((m) => m.role === "owner");
  /**
   * Open invites carry their creator's authority, and the creator holds the code. When a member is removed
   * (role null) or demoted, drop the invites they made that their new role couldn't make. Returns the codes.
   */
  function dropInvitesBy(doc, acct, role) {
    const keep = (i) => i.createdBy !== acct || (MANAGE.includes(role) && (i.role !== "owner" || role === "owner"));
    const gone = doc.invites.filter((i) => !keep(i)).map((i) => i.code);
    if (gone.length) doc.invites = doc.invites.filter(keep);
    return gone;
  }
  const delPointers = (codes) => Promise.all(codes.map((code) => getStore().del(inviteKey(code)).catch(() => false)));
  const findMember = (doc, acct) => doc.members.find((m) => m.accountId === acct) ?? fail(404, "not_found", "No such member.");
  const findSub = (doc, id) => doc.subs.find((x) => x.id === id) ?? fail(404, "not_found", "No such subscription.");
  const findBill = (doc, id) => doc.bills.find((x) => x.id === id) ?? fail(404, "not_found", "No such bill.");
  const liveInvites = (doc) => (doc.invites = doc.invites.filter((i) => Date.parse(i.expiresAt) > now()));
  const inviteUrl = (ctx, code) => {
    const base = opts.appUrl ?? process.env.TAKARA_APP_URL ?? `${ctx.origin}${opts.appPath ?? "/app"}`;
    return `${base}${base.includes("?") ? "&" : "?"}invite=${encodeURIComponent(code)}`;
  };

  // ---------------------------------------------------------------- routes
  const R = [];
  const route = (method, pattern, fn, { auth = true } = {}) => R.push({ method, parts: pattern.split("/"), fn, auth });

  route("POST", "auth/challenge", (c) => { ipLimit(c.ip); return createChallenge(getStore(), c.body ?? {}, now()); }, { auth: false });
  route("POST", "auth/verify", async (c) => {
    const secret = getSecret();
    const s = await verifyChallenge(getStore(), c.body ?? {}, { keyCheck });
    return { token: signSession(s, secret, now()), accountId: s.acct, network: s.net, memberships: await memberships(s) };
  }, { auth: false });

  route("GET", "v1/me", async (c) => ({ accountId: c.s.acct, network: c.s.net, memberships: await memberships(c.s) }));

  // business
  route("POST", "v1/biz", async (c) => {
    strictKeys(c.body, ["name", "timezone", "country"]);
    const idx = (await getStore().get(acctKey(c.s.net, c.s.acct)))?.value || [];
    if (idx.length >= LIMITS.bizPerAccount) fail(409, "too_many", `An account can belong to at most ${LIMITS.bizPerAccount} businesses.`);
    const t = isoNow(now());
    const business = { id: newId("b_"), name: vName(c.body.name), network: c.s.net, currency: "USDC", timezone: c.body.timezone == null || c.body.timezone === "" ? "UTC" : vTz(c.body.timezone), createdAt: t, createdBy: c.s.acct, treasury: null };
    const country = vCountry(c.body.country);
    if (country) business.country = country;
    const owner = { accountId: c.s.acct, name: c.s.acct, role: "owner", status: "active", joinedAt: t, payout: null, payoutPending: null, pay: null };
    const doc = { business, members: [owner], subs: [], bills: [], invites: [], log: [] };
    log(doc, c.s.acct, "biz.create", `Created ${business.name}`, now());
    await getStore().put(bizKey(business.id), doc, { create: true });
    await indexSet(c.s.net, c.s.acct, business.id, "owner");
    return { status: 201, json: business };
  });
  route("GET", "v1/biz/:id", (c) => read(c, null, (doc, me, today) => {
    const fin = FIN.includes(me.role);
    const counts = fin ? {
      members: doc.members.length,
      subs: doc.subs.filter((s) => subLive(s, today)).length,
      bills: doc.bills.filter((b) => b.status === "open").length,
      invites: MANAGE.includes(me.role) ? doc.invites.filter((i) => Date.parse(i.expiresAt) > now()).length : null,
      alerts: alerts(doc, me, today, now()).length,
    } : null;
    return { business: bizOut(doc.business, me.role), me: memberOut(me, today), counts };
  }));
  route("PATCH", "v1/biz/:id", (c) => mutate(c, MANAGE, (doc, me) => {
    strictKeys(c.body, ["name", "timezone", "country", "reserveTargetDays"]);
    const b = doc.business;
    if (c.body.name !== undefined) b.name = vName(c.body.name);
    if (c.body.timezone !== undefined) b.timezone = vTz(c.body.timezone);
    if (c.body.country !== undefined) { const v = vCountry(c.body.country); if (v) b.country = v; else delete b.country; }
    if (c.body.reserveTargetDays !== undefined) { const v = vReserveDays(c.body.reserveTargetDays); if (v) b.reserveTargetDays = v; else delete b.reserveTargetDays; }
    log(doc, me.accountId, "biz.update", `Updated business settings`, now());
    return b;
  }));
  route("DELETE", "v1/biz/:id", async (c) => {
    const doc = await loadBiz(c.params.id);
    access(doc, c.s, ["owner"]);
    await update(getStore(), bizKey(c.params.id), (cur) => {
      if (!cur) fail(404, "not_found", "No such business.");
      access(cur, c.s, ["owner"]);
      return { value: null, result: null };
    });
    await Promise.all(doc.invites.map((i) => getStore().del(inviteKey(i.code))));
    await Promise.all(doc.members.map((m) => indexSet(doc.business.network, m.accountId, doc.business.id, null).catch(() => {})));
    return { ok: true };
  });

  // treasury
  route("POST", "v1/biz/:id/treasury", async (c) => {
    strictKeys(c.body, ["contract"]);
    const doc = await loadBiz(c.params.id);
    access(doc, c.s, ["owner"]);
    const contract = vAccount(doc.business.network, c.body.contract, "contract");
    let cfg;
    try { cfg = await treasuryConfig(doc.business.network, contract); } catch { cfg = null; }
    if (!cfg || !Array.isArray(cfg.owners)) fail(400, "treasury_unreadable", `Couldn't read a Takara treasury at ${contract} on NEAR ${doc.business.network}.`);
    if (!cfg.owners.includes(c.s.acct)) fail(403, "not_treasury_owner", `${c.s.acct} isn't an owner of ${contract}. Only one of its owners can link it.`);
    return mutate(c, ["owner"], (d, me) => {
      d.business.treasury = { contract, linkedAt: isoNow(now()), linkedBy: me.accountId };
      log(d, me.accountId, "treasury.link", `Linked treasury ${contract}`, now());
      return d.business;
    });
  });
  route("DELETE", "v1/biz/:id/treasury", (c) => mutate(c, ["owner"], (doc, me) => {
    if (doc.business.treasury) log(doc, me.accountId, "treasury.unlink", `Unlinked treasury ${doc.business.treasury.contract}`, now());
    doc.business.treasury = null;
    return doc.business;
  }));

  // members
  route("GET", "v1/biz/:id/members", (c) => read(c, null, (doc, me, today) => (FIN.includes(me.role) ? doc.members : [me]).map((m) => memberOut(m, today))));
  route("PATCH", "v1/biz/:id/members/:acct", (c) => mutate(c, MANAGE, (doc, me, today) => {
    strictKeys(c.body, ["role", "pay", "name"]);
    const m = findMember(doc, c.params.acct);
    if (m.role === "owner" && me.role !== "owner") fail(403, "forbidden", "Only an owner can change an owner.");
    let roleChanged = false, dropped = [];
    if (c.body.role !== undefined && c.body.role !== m.role) {
      const role = vEnum(c.body.role, ROLES, "role");
      if (role === "owner" && me.role !== "owner") fail(403, "forbidden", "Only an owner can make someone an owner.");
      if (m.role === "owner" && owners(doc).length === 1) fail(409, "last_owner", "A business needs at least one owner. Make someone else an owner first.");
      log(doc, me.accountId, "member.role", `${m.name}: ${m.role} -> ${role}`, now());
      m.role = role;
      roleChanged = true;
      dropped = dropInvitesBy(doc, m.accountId, role);
    }
    if (c.body.name !== undefined) m.name = vName(c.body.name);
    if (c.body.pay !== undefined) {
      m.pay = vPay(c.body.pay, m.pay);
      log(doc, me.accountId, "member.pay", m.pay ? `${m.name}: pay ${fmtAmt(m.pay.amount)} ${m.pay.cadence} from ${m.pay.nextDate}` : `${m.name}: pay schedule removed`, now());
    }
    if (c.body.name !== undefined && c.body.pay === undefined && !roleChanged) log(doc, me.accountId, "member.update", `Renamed member to ${m.name}`, now());
    const out = memberOut(m, today);
    return { out, after: roleChanged ? () => Promise.all([indexSet(doc.business.network, m.accountId, doc.business.id, m.role), delPointers(dropped)]) : null };
  }));
  route("DELETE", "v1/biz/:id/members/:acct", (c) => mutate(c, MANAGE, (doc, me) => {
    const m = findMember(doc, c.params.acct);
    if (m.role === "owner" && me.role !== "owner") fail(403, "forbidden", "Only an owner can remove an owner.");
    if (m.role === "owner" && owners(doc).length === 1) fail(409, "last_owner", "You can't remove the last owner.");
    doc.members = doc.members.filter((x) => x !== m);
    const dropped = dropInvitesBy(doc, m.accountId, null);
    log(doc, me.accountId, "member.remove", `Removed ${m.name} (${m.accountId})${dropped.length ? `, and cancelled ${plural(dropped.length, "invite")} they had sent` : ""}`, now());
    return { out: { ok: true }, after: () => Promise.all([indexSet(doc.business.network, m.accountId, doc.business.id, null), delPointers(dropped)]) };
  }));
  route("POST", "v1/biz/:id/members/:acct/payout", (c) => mutate(c, null, (doc, me, today) => {
    strictKeys(c.body, ["address"]);
    // Role check before the lookup, so an employee can't probe who is a member (403 vs 404).
    if (c.params.acct !== me.accountId && !FIN.includes(me.role)) fail(403, "forbidden", "You can only change your own payout address.");
    const m = findMember(doc, c.params.acct);
    const self = m.accountId === me.accountId;
    if (!self && m.role === "owner" && me.role !== "owner") fail(403, "forbidden", "Only an owner can change an owner's payout address.");
    const address = vAccount(doc.business.network, c.body.address, "address");
    const t = isoNow(now());
    // Applies at once only for an owner changing someone else's address, or an owner with nobody else who could
    // approve their own change. Everything else waits for an owner, admin or signer who is neither the requester
    // nor the member.
    const otherApprover = doc.members.some((x) => x.accountId !== me.accountId && FIN.includes(x.role));
    const applies = me.role === "owner" && (!self || !otherApprover);
    if (!applies) {
      m.payoutPending = { address, requestedAt: t, requestedBy: me.accountId };
      log(doc, me.accountId, "payout.request", self ? `${m.name} asked to change payout address to ${address}` : `${me.name} asked to change ${m.name}'s payout address to ${address}`, now());
    } else {
      m.payout = { chain: "near", token: "USDC", address };
      m.payoutPending = null;
      log(doc, me.accountId, "payout.set", `Set ${m.name}'s payout address to ${address}`, now());
    }
    return memberOut(m, today);
  }));
  for (const verb of ["approve", "reject"]) {
    route("POST", `v1/biz/:id/members/:acct/payout/${verb}`, (c) => mutate(c, FIN, (doc, me, today) => {
      // address (optional): the pending address the approver saw. If the member replaced the request since,
      // the decision doesn't silently apply to the new address.
      strictKeys(c.body ?? {}, ["address"]);
      const m = findMember(doc, c.params.acct);
      if (!m.payoutPending) fail(409, "nothing_pending", "There's no payout change waiting for approval.");
      if (!canDecidePayout(doc, m, me)) fail(403, "forbidden", m.accountId === me.accountId ? "Someone else has to approve or reject your own payout change." : "Someone other than the person who asked for this change has to approve or reject it.");
      const addr = m.payoutPending.address;
      const seen = c.body?.address;
      if (seen != null && seen !== "" && seen !== addr) fail(409, "payout_changed", `The pending payout address changed to ${addr}. Review it again.`);
      if (verb === "approve") m.payout = { chain: "near", token: "USDC", address: addr };
      m.payoutPending = null;
      log(doc, me.accountId, `payout.${verb}`, `${verb === "approve" ? "Approved" : "Rejected"} ${m.name}'s payout address ${addr}`, now());
      return memberOut(m, today);
    }));
  }

  // invites
  /** An invite record (without its code) from POST /invites fields; also used for member import. */
  function makeInvite(b, me, bizId) {
    const role = vEnum(b.role, ROLES, "role");
    if (role === "owner" && me.role !== "owner") fail(403, "forbidden", "Only an owner can invite an owner.");
    const inv = { bizId, role, name: vName(b.name), email: vEmail(b.email), payAmount: null, payCadence: null, payNextDate: null, expiresAt: new Date(now() + INVITE_TTL_MS).toISOString(), createdBy: me.accountId };
    if (b.payAmount != null && b.payAmount !== "") {
      inv.payAmount = vAmount(b.payAmount, "payAmount");
      inv.payCadence = vEnum(b.payCadence ?? "monthly", PAY_CADENCES, "payCadence");
      inv.payNextDate = b.payNextDate == null || b.payNextDate === "" ? null : vDate(b.payNextDate, "payNextDate");
    } else if (b.payCadence != null || b.payNextDate != null) fail(400, "bad_payAmount", "payAmount is required with payCadence or payNextDate");
    return inv;
  }
  const newCode = () => randomBytes(18).toString("base64url");
  const putPointer = (code, inv) => getStore().put(inviteKey(code), { bizId: inv.bizId, expiresAt: inv.expiresAt }, { create: true, ttlMs: INVITE_TTL_MS });

  route("POST", "v1/biz/:id/invites", async (c) => {
    strictKeys(c.body, ["name", "email", "role", "payAmount", "payCadence", "payNextDate"]);
    const doc = await loadBiz(c.params.id);
    const me = access(doc, c.s, MANAGE);
    const inv = makeInvite(c.body, me, doc.business.id);
    const role = inv.role;
    const code = newCode();
    await putPointer(code, inv);
    await mutate(c, MANAGE, (d, me2) => {
      liveInvites(d);
      if (d.invites.length >= LIMITS.invites) fail(409, "too_many", `At most ${LIMITS.invites} open invites.`);
      if (role === "owner" && me2.role !== "owner") fail(403, "forbidden", "Only an owner can invite an owner.");
      d.invites.push({ code, ...inv });
      log(d, me2.accountId, "invite.create", `Invited ${inv.name} as ${role}`, now());
    });
    return { status: 201, json: { code, url: inviteUrl(c, code) } };
  });
  // An admin sees owner invites (who, when) but not their code or link: holding it would let them make an owner.
  route("GET", "v1/biz/:id/invites", (c) => read(c, MANAGE, (doc, me) => doc.invites.filter((i) => Date.parse(i.expiresAt) > now()).map((i) => {
    if (canSeeInviteCode(me, i)) return { ...i, url: inviteUrl(c, i.code) };
    const { code, ...rest } = i;
    return { ...rest, code: null, url: null };
  })));
  route("DELETE", "v1/biz/:id/invites/:code", async (c) => {
    await mutate(c, MANAGE, (doc, me) => {
      const i = doc.invites.find((x) => x.code === c.params.code) ?? fail(404, "not_found", "No such invite.");
      doc.invites = doc.invites.filter((x) => x !== i);
      log(doc, me.accountId, "invite.cancel", `Cancelled the invite for ${i.name}`, now());
    });
    await getStore().del(inviteKey(c.params.code));
    return { ok: true };
  });
  async function openInvite(c) {
    const code = c.params.code;
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) fail(404, "not_found", "This invite doesn't exist or has expired.");
    const ptr = await getStore().get(inviteKey(code));
    if (!ptr) fail(404, "not_found", "This invite doesn't exist or has expired.");
    const r = await getStore().get(bizKey(ptr.value.bizId));
    const inv = r?.value.invites.find((i) => i.code === code && Date.parse(i.expiresAt) > now());
    if (!inv) fail(404, "not_found", "This invite doesn't exist or has expired.");
    if (r.value.business.network !== c.s.net) fail(409, "wrong_network", `This invite is for a business on NEAR ${r.value.business.network}. Sign in on ${r.value.business.network} to accept it.`);
    return { doc: r.value, inv };
  }
  route("GET", "v1/invites/:code", async (c) => {
    const { doc, inv } = await openInvite(c);
    return { bizName: doc.business.name, role: inv.role, name: inv.name };
  });
  route("POST", "v1/invites/:code/accept", async (c) => {
    strictKeys(c.body, ["name", "payoutAddress"]);
    const { doc } = await openInvite(c);
    const net = doc.business.network;
    const name = c.body.name == null || c.body.name === "" ? null : vName(c.body.name);
    const payout = c.body.payoutAddress == null || c.body.payoutAddress === "" ? null : vAccount(net, c.body.payoutAddress, "payoutAddress");
    let member;
    await update(getStore(), bizKey(doc.business.id), (d) => {
      const inv = d?.invites.find((i) => i.code === c.params.code && Date.parse(i.expiresAt) > now());
      if (!inv) fail(404, "not_found", "This invite doesn't exist or has expired.");
      if (d.members.some((m) => m.accountId === c.s.acct)) fail(409, "already_member", "You're already a member of this business.");
      if (d.members.length >= LIMITS.members) fail(409, "too_many", `A business can have at most ${LIMITS.members} members.`);
      const t = isoNow(now());
      member = {
        accountId: c.s.acct, name: name ?? inv.name, ...(inv.email ? { email: inv.email } : {}), role: inv.role, status: "active", joinedAt: t, invitedBy: inv.createdBy,
        // The joiner's own signed-in account applies at once. Any other address waits for approval,
        // so whoever holds a leaked link can't route pay to a third account unseen.
        payout: payout && payout === c.s.acct ? { chain: "near", token: "USDC", address: payout } : null,
        payoutPending: payout && payout !== c.s.acct ? { address: payout, requestedAt: t, requestedBy: c.s.acct } : null,
        pay: inv.payAmount ? { amount: inv.payAmount, cadence: inv.payCadence, nextDate: inv.payNextDate ?? todayIn(d.business.timezone, now()) } : null,
      };
      d.members.push(member);
      d.invites = d.invites.filter((i) => i !== inv);
      log(d, c.s.acct, "invite.accept", `${member.name} joined as ${member.role}`, now());
      return { value: d };
    });
    await indexSet(net, c.s.acct, doc.business.id, member.role);
    await getStore().del(inviteKey(c.params.code));
    return { status: 201, json: memberOut(member, todayIn(doc.business.timezone, now())) };
  });

  // subscriptions
  route("GET", "v1/biz/:id/subs", (c) => read(c, FIN, (doc) => doc.subs));
  route("POST", "v1/biz/:id/subs", async (c) => ({ status: 201, json: await mutate(c, FIN, (doc, me, today) => {
    if (doc.subs.length >= LIMITS.subs) fail(409, "too_many", `At most ${LIMITS.subs} subscriptions.`);
    const s = { id: newId("s_"), ...cleanSub(c.body, {}, today, { create: true }), status: "active", createdAt: isoNow(now()), createdBy: me.accountId };
    doc.subs.push(s);
    log(doc, me.accountId, "sub.create", `Added subscription ${s.vendor}, ${fmtAmt(s.amount)} ${s.cadence}`, now());
    return s;
  }) }));
  route("PATCH", "v1/biz/:id/subs/:sid", (c) => mutate(c, FIN, (doc, me, today) => {
    const i = doc.subs.indexOf(findSub(doc, c.params.sid));
    doc.subs[i] = cleanSub(c.body, doc.subs[i], today, { create: false });
    log(doc, me.accountId, "sub.update", `Updated subscription ${doc.subs[i].vendor}`, now());
    return doc.subs[i];
  }));
  route("DELETE", "v1/biz/:id/subs/:sid", (c) => mutate(c, FIN, (doc, me) => {
    const s = findSub(doc, c.params.sid);
    doc.subs = doc.subs.filter((x) => x !== s);
    log(doc, me.accountId, "sub.delete", `Deleted subscription ${s.vendor}`, now());
    return { ok: true };
  }));
  route("POST", "v1/biz/:id/subs/:sid/cancel", (c) => mutate(c, FIN, (doc, me) => {
    strictKeys(c.body ?? {}, []);
    const s = findSub(doc, c.params.sid);
    if (s.status === "cancelled") fail(409, "already_cancelled", "This subscription is already cancelled.");
    s.status = "cancelled";
    s.cancelledAt = isoNow(now());
    log(doc, me.accountId, "sub.cancel", `Cancelled subscription ${s.vendor}`, now());
    return s;
  }));
  route("POST", "v1/biz/:id/subs/:sid/paid", (c) => mutate(c, FIN, (doc, me, today) => {
    strictKeys(c.body ?? {}, ["tx"]);
    const tx = vTx(c.body?.tx);
    const s = findSub(doc, c.params.sid);
    if (s.status !== "active") fail(409, "not_active", "This subscription is cancelled.");
    if (s.endDate && s.nextDueDate > s.endDate) fail(409, "ended", `This subscription ended on ${s.endDate}.`);
    const paid = s.nextDueDate;
    s.nextDueDate = advance(paid, s.cadence, s.startDate);
    log(doc, me.accountId, "sub.paid", `Marked ${s.vendor} paid for ${paid} (${fmtAmt(s.amount)})${tx ? `, tx ${tx}` : ""}. Next due ${s.endDate && s.nextDueDate > s.endDate ? "none (ended)" : s.nextDueDate}`, now());
    return s;
  }));

  // bills
  route("GET", "v1/biz/:id/bills", (c) => read(c, FIN, (doc) => doc.bills));
  route("POST", "v1/biz/:id/bills", async (c) => ({ status: 201, json: await mutate(c, FIN, (doc, me) => {
    if (doc.bills.length >= LIMITS.bills) fail(409, "too_many", `At most ${LIMITS.bills} bills.`);
    const b = { id: newId("l_"), ...cleanBill(c.body, {}, { create: true }), status: "open", createdAt: isoNow(now()), createdBy: me.accountId };
    doc.bills.push(b);
    log(doc, me.accountId, "bill.create", `Added bill from ${b.vendor}, ${fmtAmt(b.amount, b.currency)} due ${b.dueDate}`, now());
    return b;
  }) }));
  route("PATCH", "v1/biz/:id/bills/:bid", (c) => mutate(c, FIN, (doc, me) => {
    const i = doc.bills.indexOf(findBill(doc, c.params.bid));
    doc.bills[i] = cleanBill(c.body, doc.bills[i], { create: false });
    log(doc, me.accountId, "bill.update", `Updated bill from ${doc.bills[i].vendor}`, now());
    return doc.bills[i];
  }));
  route("DELETE", "v1/biz/:id/bills/:bid", (c) => mutate(c, FIN, (doc, me) => {
    const b = findBill(doc, c.params.bid);
    doc.bills = doc.bills.filter((x) => x !== b);
    log(doc, me.accountId, "bill.delete", `Deleted bill from ${b.vendor}`, now());
    return { ok: true };
  }));
  route("POST", "v1/biz/:id/bills/:bid/paid", (c) => mutate(c, FIN, (doc, me) => {
    strictKeys(c.body ?? {}, ["tx"]);
    const tx = vTx(c.body?.tx);
    const b = findBill(doc, c.params.bid);
    if (b.status !== "open") fail(409, "not_open", `This bill is ${b.status}.`);
    b.status = "paid";
    b.paidAt = isoNow(now());
    if (tx) b.paidTx = tx;
    log(doc, me.accountId, "bill.paid", `Marked the bill from ${b.vendor} paid (${fmtAmt(b.amount, b.currency)})${tx ? `, tx ${tx}` : ""}`, now());
    return b;
  }));

  // computed views
  route("GET", "v1/biz/:id/schedule", (c) => read(c, null, (doc, me, today) => {
    const raw = c.query.get("days");
    const days = raw == null || raw === "" ? 60 : Number(raw);
    if (!Number.isInteger(days) || days < 0 || days > 366) fail(400, "bad_days", "days must be a whole number from 0 to 366");
    return schedule(doc, me, today, days);
  }));
  route("GET", "v1/biz/:id/alerts", (c) => read(c, null, (doc, me, today) => alerts(doc, me, today, now())));
  route("GET", "v1/biz/:id/activity", (c) => read(c, FIN, (doc) => doc.log));
  route("GET", "v1/biz/:id/export.csv", (c) => read(c, FIN, (doc, me, today) => {
    const what = c.query.get("what") || "subs";
    const spec = (Object.hasOwn(CSV, what) && CSV[what]) || fail(400, "bad_what", "what must be subs, bills or members");
    const slug = doc.business.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "business";
    return { status: 200, type: "text/csv; charset=utf-8", headers: { "content-disposition": `attachment; filename="${slug}-${what}-${today}.csv"` }, text: toCsv(spec.cols, spec.rows(doc, today)) };
  }));
  route("POST", "v1/biz/:id/import", async (c) => {
    strictKeys(c.body, ["what", "rows"]);
    const what = vEnum(c.body.what, ["members", "subs"], "what");
    if (!Array.isArray(c.body.rows)) fail(400, "bad_rows", "rows must be an array");
    if (c.body.rows.length > LIMITS.importRows) fail(400, "bad_rows", `At most ${LIMITS.importRows} rows per import.`);
    // Members: each row becomes an invite, the same record as POST /invites. Nobody joins or enters an
    // account index until they accept it themselves. Subscriptions are added directly.
    return mutate(c, MANAGE, (doc, me, today) => {
      const skipped = [];
      const added = [];
      const fresh = []; // [code, invite] pointers to write once this version of the document is saved
      if (what === "members") liveInvites(doc);
      c.body.rows.forEach((raw, row) => {
        try {
          const r = normalizeRow(what, raw);
          if (what === "members") {
            // accountId and payoutAddress columns are accepted (an export imports cleanly) but not used:
            // the person picks their account by accepting, and their payout address when they join.
            if (r.accountId && doc.members.some((m) => m.accountId === r.accountId)) throw new Error("already a member");
            if (doc.invites.length >= LIMITS.invites) throw new Error(`at most ${LIMITS.invites} open invites`);
            const inv = makeInvite({ name: r.name, email: r.email, role: r.role ?? "employee", payAmount: r.payAmount, payCadence: r.payCadence, payNextDate: r.payNextDate }, me, doc.business.id);
            const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
            if (doc.invites.some((i) => same(i.name, inv.name) && same(i.email, inv.email))) throw new Error("already invited");
            const code = newCode();
            doc.invites.push({ code, ...inv });
            fresh.push([code, inv]);
            added.push({ name: inv.name, role: inv.role, code, url: inviteUrl(c, code) });
          } else {
            if (r.status && r.status !== "active") throw new Error(`status is ${String(r.status).slice(0, 20)}`);
            delete r.status;
            if (doc.subs.length >= LIMITS.subs) throw new Error("subscription limit reached");
            const s = { id: newId("s_"), ...cleanSub(r, {}, today, { create: true }), status: "active", createdAt: isoNow(now()), createdBy: me.accountId };
            if (doc.subs.some((x) => x.status === "active" && x.vendor.toLowerCase() === s.vendor.toLowerCase() && x.amount === s.amount && x.cadence === s.cadence)) throw new Error("duplicate of an existing subscription");
            doc.subs.push(s);
            added.push(s);
          }
        } catch (e) {
          if (e.status && e.status !== 400 && e.status !== 403) throw e;
          skipped.push({ row, reason: e.message });
        }
      });
      if (added.length) log(doc, me.accountId, `import.${what}`, what === "members" ? `Invited ${plural(added.length, "person")} by import${skipped.length ? `, skipped ${skipped.length}` : ""}` : `Imported ${plural(added.length, "subscription")}${skipped.length ? `, skipped ${skipped.length}` : ""}`, now());
      return {
        out: what === "members" ? { added, skipped } : { added: added.length, skipped },
        after: fresh.length ? () => Promise.all(fresh.map(([code, inv]) => putPointer(code, inv))) : null,
      };
    });
  });
  route("POST", "v1/biz/:id/ask", (c) => read(c, null, (doc, me, today) => {
    strictKeys(c.body, ["question"]);
    if (typeof c.body.question !== "string" || c.body.question.length > 500) fail(400, "bad_question", "question must be text up to 500 characters");
    return ask(doc, me, c.body.question, today);
  }));

  // ---------------------------------------------------------------- dispatch
  function match(method, segs) {
    let pathHit = false;
    for (const r of R) {
      if (r.parts.length !== segs.length) continue;
      const params = {};
      if (!r.parts.every((p, i) => (p.startsWith(":") ? ((params[p.slice(1)] = segs[i]), true) : p === segs[i]))) continue;
      pathHit = true;
      if (r.method === method) return { r, params };
    }
    return pathHit ? "method" : null;
  }

  async function handle({ method, path, query, headers = {}, body, origin = "", ip = null }) {
    try {
      let segs;
      try { segs = String(path || "").split("/").filter(Boolean).map(decodeURIComponent); } catch { fail(404, "not_found", "Not found."); }
      const m = match(method, segs);
      if (m === "method") fail(405, "method_not_allowed", "Method not allowed.");
      if (!m) fail(404, "not_found", "Not found.");
      const ctx = { params: m.params, body: body ?? (method === "GET" || method === "DELETE" ? null : {}), query: query ?? new URLSearchParams(), origin, ip };
      if (m.r.auth) {
        const h = String(headers.authorization || headers.Authorization || "");
        const s = /^Bearer\s+(\S+)$/i.test(h) ? readSession(h.replace(/^Bearer\s+/i, ""), getSecret(), now()) : null;
        if (!s) fail(401, "unauthorized", "Sign in again: your session is missing or expired.");
        ctx.s = s;
        if (method !== "GET") rateLimit(s);
      }
      if (ctx.body == null && method !== "GET" && method !== "DELETE") ctx.body = {};
      const out = await m.r.fn(ctx);
      if (out && typeof out === "object" && "status" in out && ("json" in out || "text" in out)) return out;
      return { status: 200, json: out ?? { ok: true } };
    } catch (e) {
      if (e.status && e.code) return { status: e.status, json: { error: e.code, message: e.message } };
      console.error("[takara] workspace error:", String(e?.message || e).slice(0, 300));
      return { status: 500, json: { error: "server_error", message: "Something went wrong on our side. Try again." } };
    }
  }
  return { handle };
}

// ================================================================== store from env
let warnedFile = false;
/**
 * Blob namespace: "" only on the production deployment. Preview deployments (any pushed branch) share the
 * project's Blob token, so they get preview/; `vercel dev` and local runs get dev/. TAKARA_WS_PREFIX overrides.
 */
export function storePrefix(env = process.env) {
  if (env.TAKARA_WS_PREFIX != null) return env.TAKARA_WS_PREFIX;
  if (env.VERCEL_ENV === "preview") return "preview/";
  return isProduction(env) ? "" : "dev/";
}
/** Vercel Blob (encrypted) in production; the local JSON file otherwise. */
export function defaultStore() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const { secret, configured } = sessionSecret(); // throws 500 not_configured in production without a secret
  if (token && configured) return encrypted(createBlobStore({ token, prefix: storePrefix() }), secret);
  if (isProduction()) throw httpError(500, "not_configured", "Workspace storage isn't configured on this deployment (BLOB_READ_WRITE_TOKEN is missing).");
  const path = process.env.TAKARA_WS_FILE || join(REPO, ".data", "workspaces.json");
  if (!warnedFile) { warnedFile = true; console.warn(`[takara] workspace store: local file ${path}${configured ? " (encrypted)" : ""}${token ? " (BLOB_READ_WRITE_TOKEN is ignored without TAKARA_SESSION_SECRET)" : ""}`); }
  const file = createFileStore(path);
  return configured ? encrypted(file, secret) : file;
}

// ================================================================== Node / Vercel adapter
function readJson(req) {
  if (req.body !== undefined) { // Vercel parses JSON bodies; reading req.body throws on bad JSON
    const b = req.body;
    if (typeof b === "string") return b ? JSON.parse(b) : null;
    if (Buffer.isBuffer(b)) return b.length ? JSON.parse(b.toString("utf8")) : null;
    return b;
  }
  return new Promise((ok, no) => {
    let s = "", n = 0;
    req.on("data", (c) => { n += c.length; if (n > 2_000_000) { no(httpError(400, "too_large", "Request body is too large.")); req.destroy(); } else s += c; });
    req.on("end", () => { try { ok(s ? JSON.parse(s) : null); } catch { no(httpError(400, "bad_json", "Body must be JSON.")); } });
    req.on("error", no);
  });
}

/**
 * (req, res) handler for one mount point. prefix: "/api/auth" or "/api/v1".
 * After a Vercel rewrite the route may arrive as ?path=...; both forms work.
 */
export function nodeHandler(api, prefix) {
  return async (req, res) => {
    const url = new URL(req.url || "/", "http://x");
    let rest = url.pathname.startsWith(prefix + "/") ? url.pathname.slice(prefix.length + 1) : url.searchParams.get("path") || "";
    const kind = prefix.endsWith("/auth") ? "auth/" : "v1/";
    let out;
    try {
      const body = req.method === "GET" || req.method === "HEAD" ? null : await readJson(req);
      const proto = String(req.headers["x-forwarded-proto"] || (/^(localhost|127\.0\.0\.1)(:|$)/.test(String(req.headers.host)) ? "http" : "https")).split(",")[0];
      const host = String(req.headers["x-forwarded-host"] || req.headers.host || "takara-ai.vercel.app").split(",")[0];
      // Client IP: the first x-forwarded-for hop (set by Vercel's edge), else the socket peer.
      const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || String(req.headers["x-real-ip"] || "").trim() || req.socket?.remoteAddress || "unknown";
      out = await api.handle({ method: req.method, path: kind + rest, query: url.searchParams, headers: req.headers, body, origin: `${proto}://${host}`, ip });
    } catch (e) {
      out = e.status && e.code ? { status: e.status, json: { error: e.code, message: e.message } } : { status: 400, json: { error: "bad_json", message: "Body must be JSON." } };
    }
    res.statusCode = out.status;
    res.setHeader("cache-control", "no-store");
    for (const [k, v] of Object.entries(out.headers || {})) res.setHeader(k, v);
    if ("text" in out) { res.setHeader("content-type", out.type || "text/plain; charset=utf-8"); res.end(out.text); }
    else { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(out.json)); }
  };
}

let shared;
/** The process-wide API instance the Vercel functions and the local server use. */
export const defaultApi = (opts) => (shared ??= createWorkspaceApi(opts));
