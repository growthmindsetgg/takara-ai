// Workspace API tests: node --test platform/test/   (file store in a temp dir, RPC mocked)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceApi, advance, firstOnOrAfter, todayIn, parseAmount, schedule } from "../lib/workspace.mjs";
import { createFileStore, encrypted } from "../lib/store.mjs";
import { nep413Hash, base58Encode, AUTH_MESSAGE, AUTH_RECIPIENT, readSession } from "../lib/auth.mjs";

const SECRET = "test-secret-0123456789abcdef";
let clock = Date.parse("2026-01-20T12:00:00Z");
const dirs = [];
function setup(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "takara-ws-"));
  dirs.push(dir);
  const store = createFileStore(join(dir, "ws.json"), { now: () => clock });
  const keys = new Map(); // "net:acct" -> Set(publicKey) of FullAccess keys (mock RPC)
  const treasuries = { "treasury.acme.near": { owners: ["alice.near"] } };
  const api = createWorkspaceApi({
    store, secret: SECRET, now: () => clock, appUrl: "https://takara-ai.vercel.app/app",
    keyCheck: async (net, acct, pk) => keys.get(`${net}:${acct}`)?.has(pk) ?? false,
    treasuryConfig: async (net, c) => { if (!treasuries[c]) throw new Error("no contract"); return treasuries[c]; },
    ...extra,
  });
  return { api, store, keys, dir };
}
process.on("exit", () => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const call = async (api, method, path, { token, body, query } = {}) => {
  const r = await api.handle({ method, path, body, query: new URLSearchParams(query || {}), headers: token ? { authorization: `Bearer ${token}` } : {}, origin: "http://localhost:8787" });
  return { status: r.status, body: r.json ?? r.text, headers: r.headers, type: r.type };
};

function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return { pk: `ed25519:${base58Encode(raw)}`, signHash: (h) => sign(null, h, privateKey).toString("base64") };
}
async function signIn(env, acct, net = "mainnet") {
  const w = wallet();
  if (!env.keys.has(`${net}:${acct}`)) env.keys.set(`${net}:${acct}`, new Set());
  env.keys.get(`${net}:${acct}`).add(w.pk);
  const ch = await call(env.api, "POST", "auth/challenge", { body: { network: net } });
  assert.equal(ch.status, 200);
  const sig = w.signHash(nep413Hash({ message: ch.body.message, nonce: Buffer.from(ch.body.nonce, "base64"), recipient: ch.body.recipient }));
  const v = await call(env.api, "POST", "auth/verify", { body: { network: net, accountId: acct, publicKey: w.pk, signature: sig, nonce: ch.body.nonce } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return v.body.token;
}

// ------------------------------------------------------------------ dates and money
test("date math keeps the anchor day", () => {
  assert.equal(advance("2026-01-31", "monthly", "2026-01-31"), "2026-02-28");
  assert.equal(advance("2026-02-28", "monthly", "2026-01-31"), "2026-03-31");
  assert.equal(advance("2026-03-31", "monthly", "2026-01-31"), "2026-04-30");
  assert.equal(advance("2027-12-31", "monthly", "2026-01-31"), "2028-01-31");
  assert.equal(advance("2028-01-31", "monthly", "2026-01-31"), "2028-02-29");
  assert.equal(advance("2026-01-31", "quarterly", "2026-01-31"), "2026-04-30");
  assert.equal(advance("2026-04-30", "quarterly", "2026-01-31"), "2026-07-31");
  assert.equal(advance("2024-02-29", "yearly", "2024-02-29"), "2025-02-28");
  assert.equal(advance("2027-02-28", "yearly", "2024-02-29"), "2028-02-29");
  assert.equal(advance("2026-12-29", "weekly"), "2027-01-05");
  assert.equal(advance("2026-12-29", "biweekly"), "2027-01-12");
  // a nextDueDate moved off the anchor keeps its own day
  assert.equal(advance("2026-03-15", "monthly", "2026-01-31"), "2026-04-15");
  assert.equal(firstOnOrAfter("2025-10-31", "monthly", "2026-02-10"), "2026-02-28");
  assert.equal(firstOnOrAfter("2025-10-31", "monthly", "2026-01-31"), "2026-01-31");
  assert.equal(firstOnOrAfter("2026-01-01", "weekly", "2026-01-20"), "2026-01-22");
  assert.equal(firstOnOrAfter("2026-03-01", "monthly", "2026-01-20"), "2026-03-01");
  assert.equal(firstOnOrAfter("2025-11-30", "quarterly", "2026-03-01"), "2026-05-30");
});

test("today follows the business time zone", () => {
  const t = Date.parse("2026-01-20T23:30:00Z");
  assert.equal(todayIn("UTC", t), "2026-01-20");
  assert.equal(todayIn("Asia/Tokyo", t), "2026-01-21");
  assert.equal(todayIn("America/Los_Angeles", Date.parse("2026-01-20T05:00:00Z")), "2026-01-19");
});

test("amounts are canonical decimal strings", () => {
  assert.equal(parseAmount("10.50"), "10.5");
  assert.equal(parseAmount(12), "12");
  assert.equal(parseAmount("0.000001"), "0.000001");
  assert.equal(parseAmount("1000000000"), "1000000000");
  for (const bad of ["0", "-1", "1000000000.000001", "1.1234567", "abc", "", null, 1e-7]) assert.equal(parseAmount(bad), null, String(bad));
});

// ------------------------------------------------------------------ store
test("encrypted store: round trip, tamper and swap are refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "takara-enc-")); dirs.push(dir);
  const file = createFileStore(join(dir, "s.json"));
  const s = encrypted(file, SECRET);
  await s.put("ws/biz/a.json", { secret: "payroll 123" }, { create: true });
  assert.deepEqual((await s.get("ws/biz/a.json")).value, { secret: "payroll 123" });
  assert.ok(!readFileSync(join(dir, "s.json"), "utf8").includes("payroll"), "plaintext must not reach the store");
  const raw = (await file.get("ws/biz/a.json")).value;
  await file.put("ws/biz/b.json", raw, { create: true }); // moved to another key
  await assert.rejects(() => s.get("ws/biz/b.json"), (e) => e.status === 500);
  await assert.rejects(() => encrypted(file, "another-secret-xxxxxxxx").get("ws/biz/a.json"), (e) => e.status === 500);
  await assert.rejects(() => s.put("ws/biz/a.json", {}, { create: true }), (e) => e.conflict);
  await assert.rejects(() => s.put("ws/biz/a.json", {}, { ifMatch: "nope" }), (e) => e.conflict);
});

test("expired documents read as missing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "takara-ttl-")); dirs.push(dir);
  let t = 1000;
  const s = createFileStore(join(dir, "s.json"), { now: () => t });
  await s.put("k", { a: 1 }, { create: true, ttlMs: 100 });
  assert.ok(await s.get("k"));
  t = 1100;
  assert.equal(await s.get("k"), null);
  await s.put("k", { a: 2 }, { create: true }); // an expired doc doesn't block create
});

// ------------------------------------------------------------------ auth
test("sign-in: challenge, NEP-413 signature, full-access key, single-use nonce", async () => {
  const env = setup();
  const token = await signIn(env, "alice.near");
  assert.deepEqual(readSession(token, SECRET, clock), { acct: "alice.near", net: "mainnet" });
  const me = await call(env.api, "GET", "v1/me", { token });
  assert.deepEqual(me.body, { accountId: "alice.near", network: "mainnet", memberships: [] });

  const w = wallet();
  env.keys.set("mainnet:bob.near", new Set([w.pk]));
  const ch = await call(env.api, "POST", "auth/challenge", { body: { network: "mainnet" } });
  assert.equal(ch.body.message, AUTH_MESSAGE);
  assert.equal(ch.body.recipient, AUTH_RECIPIENT);
  assert.equal(Buffer.from(ch.body.nonce, "base64").length, 32);
  const nonce = Buffer.from(ch.body.nonce, "base64");
  const good = w.signHash(nep413Hash({ message: AUTH_MESSAGE, nonce, recipient: AUTH_RECIPIENT }));
  const wrongRecipient = w.signHash(nep413Hash({ message: AUTH_MESSAGE, nonce, recipient: "evil.example" }));
  const v = (body) => call(env.api, "POST", "auth/verify", { body: { network: "mainnet", accountId: "bob.near", publicKey: w.pk, nonce: ch.body.nonce, ...body } });
  assert.equal((await v({ signature: wrongRecipient })).status, 401);
  assert.equal((await v({ signature: good })).status, 401, "the nonce was spent by the failed attempt");

  const ch2 = await call(env.api, "POST", "auth/challenge", { body: { network: "mainnet" } });
  const sig2 = w.signHash(nep413Hash({ message: AUTH_MESSAGE, nonce: Buffer.from(ch2.body.nonce, "base64"), recipient: AUTH_RECIPIENT }));
  const ok = await call(env.api, "POST", "auth/verify", { body: { network: "mainnet", accountId: "bob.near", publicKey: w.pk, signature: sig2, nonce: ch2.body.nonce } });
  assert.equal(ok.status, 200);
  const replay = await call(env.api, "POST", "auth/verify", { body: { network: "mainnet", accountId: "bob.near", publicKey: w.pk, signature: sig2, nonce: ch2.body.nonce } });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.error, "nonce_invalid");

  // key that isn't a FullAccess key of the account
  const ch3 = await call(env.api, "POST", "auth/challenge", { body: { network: "mainnet" } });
  const w2 = wallet();
  const sig3 = w2.signHash(nep413Hash({ message: AUTH_MESSAGE, nonce: Buffer.from(ch3.body.nonce, "base64"), recipient: AUTH_RECIPIENT }));
  const r3 = await call(env.api, "POST", "auth/verify", { body: { network: "mainnet", accountId: "bob.near", publicKey: w2.pk, signature: sig3, nonce: ch3.body.nonce } });
  assert.equal(r3.status, 401);
  assert.equal(r3.body.error, "key_not_full_access");

  // nonce made for testnet can't be used on mainnet
  const ch4 = await call(env.api, "POST", "auth/challenge", { body: { network: "testnet" } });
  const sig4 = w.signHash(nep413Hash({ message: AUTH_MESSAGE, nonce: Buffer.from(ch4.body.nonce, "base64"), recipient: AUTH_RECIPIENT }));
  assert.equal((await call(env.api, "POST", "auth/verify", { body: { network: "mainnet", accountId: "bob.near", publicKey: w.pk, signature: sig4, nonce: ch4.body.nonce } })).status, 401);

  // validation
  assert.equal((await call(env.api, "POST", "auth/challenge", { body: { network: "devnet" } })).status, 400);
  assert.equal((await call(env.api, "POST", "auth/challenge", { body: { network: "mainnet", extra: 1 } })).status, 400);
  assert.equal((await call(env.api, "POST", "auth/verify", { body: { network: "mainnet", accountId: "bob.testnet", publicKey: w.pk, signature: sig2, nonce: ch2.body.nonce } })).body.error, "bad_account");

  // sessions
  assert.equal((await call(env.api, "GET", "v1/me")).status, 401);
  assert.equal((await call(env.api, "GET", "v1/me", { token: token.slice(0, -2) + "xx" })).status, 401);
  const forged = Buffer.from(JSON.stringify({ acct: "mallory.near", net: "mainnet", exp: 9e9 })).toString("base64url") + "." + token.split(".")[1];
  assert.equal((await call(env.api, "GET", "v1/me", { token: forged })).status, 401);
  const saved = clock; clock += 8 * 86400000;
  assert.equal((await call(env.api, "GET", "v1/me", { token })).status, 401, "sessions last 7 days");
  clock = saved;
});

// ------------------------------------------------------------------ businesses, invites, roles
test("business, invite, accept, roles and cross-workspace isolation", async () => {
  const env = setup();
  const A = await signIn(env, "alice.near");
  const B = await signIn(env, "bob.near");
  const C = await signIn(env, "carol.near");

  const biz = await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Acme Ltd", timezone: "Europe/Berlin", country: "DE" } });
  assert.equal(biz.status, 201);
  assert.equal(biz.body.network, "mainnet");
  assert.equal(biz.body.treasury, null);
  const id = biz.body.id;
  assert.equal((await call(env.api, "POST", "v1/biz", { token: A, body: { name: "" } })).status, 400);
  assert.equal((await call(env.api, "POST", "v1/biz", { token: A, body: { name: "X", timezone: "Mars/Base" } })).status, 400);
  assert.equal((await call(env.api, "POST", "v1/biz", { token: A, body: { name: "X", accountId: "bob.near" } })).body.error, "unknown_field");

  const bobBiz = (await call(env.api, "POST", "v1/biz", { token: B, body: { name: "Bob's Bakery" } })).body;

  // cross-workspace: B can't read or write A's business, and vice versa
  for (const [m, p, body] of [["GET", `v1/biz/${id}`], ["GET", `v1/biz/${id}/subs`], ["GET", `v1/biz/${id}/members`], ["GET", `v1/biz/${id}/schedule`], ["GET", `v1/biz/${id}/alerts`], ["GET", `v1/biz/${id}/export.csv`], ["POST", `v1/biz/${id}/ask`, { question: "what is overdue" }],
    ["PATCH", `v1/biz/${id}`, { name: "pwned" }], ["POST", `v1/biz/${id}/subs`, { vendor: "X", amount: "1", cadence: "monthly" }], ["POST", `v1/biz/${id}/invites`, { name: "Mallory", role: "owner" }], ["DELETE", `v1/biz/${id}`], ["POST", `v1/biz/${id}/members/bob.near/payout`, { address: "bob.near" }]]) {
    const r = await call(env.api, m, p, { token: B, body });
    assert.equal(r.status, 403, `${m} ${p} -> ${r.status}`);
  }
  assert.equal((await call(env.api, "GET", `v1/biz/${bobBiz.id}`, { token: A })).status, 403);
  assert.equal((await call(env.api, "GET", "v1/biz/b_doesnotexist00", { token: A })).status, 404);
  // a testnet session for the same account name isn't a member of a mainnet business
  const At = await signIn(env, "alice.testnet", "testnet");
  assert.equal((await call(env.api, "GET", `v1/biz/${id}`, { token: At })).status, 403);

  // invite bob as admin, carol as employee with pay
  const inv = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Bob", email: "bob@example.com", role: "admin" } });
  assert.equal(inv.status, 201);
  assert.match(inv.body.url, /^https:\/\/takara-ai\.vercel\.app\/app\?invite=/);
  const peek = await call(env.api, "GET", `v1/invites/${inv.body.code}`, { token: B });
  assert.deepEqual(peek.body, { bizName: "Acme Ltd", role: "admin", name: "Bob" });
  assert.equal((await call(env.api, "GET", `v1/invites/${inv.body.code}`, { token: At })).status, 409, "wrong network");
  assert.equal((await call(env.api, "GET", `v1/invites/${inv.body.code}`)).status, 401);
  const acc = await call(env.api, "POST", `v1/invites/${inv.body.code}/accept`, { token: B, body: { name: "Bob Builder" } });
  assert.equal(acc.status, 201);
  assert.equal(acc.body.role, "admin");
  assert.equal(acc.body.accountId, "bob.near");
  assert.equal((await call(env.api, "POST", `v1/invites/${inv.body.code}/accept`, { token: C, body: {} })).status, 404, "invite is single use");
  const meB = await call(env.api, "GET", "v1/me", { token: B });
  assert.deepEqual(meB.body.memberships.map((m) => [m.name, m.role]).sort(), [["Acme Ltd", "admin"], ["Bob's Bakery", "owner"]]);

  // admin can't invite or create owners
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/invites`, { token: B, body: { name: "Eve", role: "owner" } })).status, 403);
  const inv2 = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: B, body: { name: "Carol", role: "employee", payAmount: "3000", payCadence: "monthly", payNextDate: "2026-01-31" } });
  assert.equal(inv2.status, 201);
  const invites = await call(env.api, "GET", `v1/biz/${id}/invites`, { token: A });
  assert.equal(invites.body.length, 1);
  assert.equal(invites.body[0].payAmount, "3000");
  const carol = await call(env.api, "POST", `v1/invites/${inv2.body.code}/accept`, { token: C, body: { name: "Carol", payoutAddress: "carol-pay.near" } });
  assert.equal(carol.status, 201);
  assert.deepEqual(carol.body.pay, { amount: "3000", cadence: "monthly", nextDate: "2026-01-31" });
  assert.equal(carol.body.payout, null);
  assert.equal(carol.body.payoutPending.address, "carol-pay.near", "first payout address waits for approval");

  // employee view
  const bizC = await call(env.api, "GET", `v1/biz/${id}`, { token: C });
  assert.deepEqual(Object.keys(bizC.body.business).sort(), ["currency", "id", "name", "network", "timezone"]);
  assert.equal(bizC.body.counts, null);
  assert.equal(bizC.body.me.accountId, "carol.near");
  const memC = await call(env.api, "GET", `v1/biz/${id}/members`, { token: C });
  assert.deepEqual(memC.body.map((m) => m.accountId), ["carol.near"]);
  for (const p of ["subs", "bills", "invites", "activity", "export.csv"]) assert.equal((await call(env.api, "GET", `v1/biz/${id}/${p}`, { token: C })).status, 403, p);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/subs`, { token: C, body: { vendor: "X", amount: "1" } })).status, 403);
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/carol.near`, { token: C, body: { role: "owner" } })).status, 403);
  const schedC = await call(env.api, "GET", `v1/biz/${id}/schedule`, { token: C });
  assert.ok(schedC.body.length > 0 && schedC.body.every((x) => x.kind === "pay" && x.id === "carol.near"));
  const askC = await call(env.api, "POST", `v1/biz/${id}/ask`, { token: C, body: { question: "who's on payroll?" } });
  assert.doesNotMatch(askC.body.answer, /Bob|alice/i, "employee can't see the team through ask");
  const askC2 = await call(env.api, "POST", `v1/biz/${id}/ask`, { token: C, body: { question: "when is my next pay day?" } });
  assert.match(askC2.body.answer, /2026-01-31.*3,000\.00 USDC/);

  // payout: pending -> approve (not by self)
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout/approve`, { token: C })).status, 403);
  const appr = await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout/approve`, { token: B });
  assert.equal(appr.status, 200);
  assert.equal(appr.body.payout.address, "carol-pay.near");
  assert.equal(appr.body.payoutPending, null);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout/approve`, { token: B })).status, 409);
  const ch = await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout`, { token: C, body: { address: "carol-new.near" } });
  assert.equal(ch.body.payout.address, "carol-pay.near");
  assert.equal(ch.body.payoutPending.address, "carol-new.near");
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/members/bob.near/payout`, { token: C, body: { address: "carol.near" } })).status, 403);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout`, { token: C, body: { address: "carol.testnet" } })).status, 400);
  const alertsA = await call(env.api, "GET", `v1/biz/${id}/alerts`, { token: A });
  assert.ok(alertsA.body.some((a) => a.kind === "payout_pending" && a.id === "carol.near"));
  const rej = await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout/reject`, { token: A });
  assert.equal(rej.body.payoutPending, null);
  assert.equal(rej.body.payout.address, "carol-pay.near");
  const direct = await call(env.api, "POST", `v1/biz/${id}/members/carol.near/payout`, { token: A, body: { address: "carol-direct.near" } });
  assert.equal(direct.body.payout.address, "carol-direct.near");

  // roles: last-owner protection, owners only by owners
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/members/alice.near`, { token: B })).status, 403, "admin can't remove an owner");
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/alice.near`, { token: B, body: { name: "x" } })).status, 403);
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/carol.near`, { token: B, body: { role: "owner" } })).status, 403);
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/members/alice.near`, { token: A })).status, 409, "last owner");
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/alice.near`, { token: A, body: { role: "admin" } })).status, 409, "last owner can't demote");
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}`, { token: B })).status, 403, "admin can't delete the business");
  const promote = await call(env.api, "PATCH", `v1/biz/${id}/members/bob.near`, { token: A, body: { role: "owner" } });
  assert.equal(promote.body.role, "owner");
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/alice.near`, { token: A, body: { role: "admin" } })).status, 200, "now there's another owner");
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/members/bob.near`, { token: A })).status, 403, "admin alice can't remove owner bob");
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/carol.near`, { token: B, body: { pay: { amount: "3200" } } })).body.pay.amount, "3200");
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/carol.near`, { token: B, body: { pay: { amount: "-1" } } })).status, 400);
  const meA = await call(env.api, "GET", "v1/me", { token: A });
  assert.equal(meA.body.memberships[0].role, "admin");

  // remove carol: she loses access
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/members/carol.near`, { token: B })).status, 200);
  assert.equal((await call(env.api, "GET", `v1/biz/${id}`, { token: C })).status, 403);
  assert.deepEqual((await call(env.api, "GET", "v1/me", { token: C })).body.memberships, []);

  // treasury link: only an on-chain owner of the contract
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/treasury`, { token: B, body: { contract: "treasury.acme.near" } })).status, 403, "bob owns the business but not the treasury");
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/alice.near`, { token: B, body: { role: "owner" } })).status, 200);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/treasury`, { token: A, body: { contract: "missing.near" } })).status, 400);
  const link = await call(env.api, "POST", `v1/biz/${id}/treasury`, { token: A, body: { contract: "treasury.acme.near" } });
  assert.equal(link.status, 200);
  assert.equal(link.body.treasury.contract, "treasury.acme.near");
  assert.equal(link.body.treasury.linkedBy, "alice.near");
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/treasury`, { token: A })).body.treasury, null);

  // activity
  const act = await call(env.api, "GET", `v1/biz/${id}/activity`, { token: A });
  assert.ok(act.body.length > 5 && act.body[0].action === "treasury.unlink");

  // delete business: gone for everyone
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}`, { token: B })).status, 200);
  assert.equal((await call(env.api, "GET", `v1/biz/${id}`, { token: A })).status, 404);
  assert.deepEqual((await call(env.api, "GET", "v1/me", { token: A })).body.memberships, []);
  assert.deepEqual((await call(env.api, "GET", "v1/me", { token: B })).body.memberships.map((m) => m.bizId), [bobBiz.id]);
});

test("a sole owner can set their own payout; with another approver it waits", async () => {
  const env = setup();
  const A = await signIn(env, "alice.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Solo" } })).body.id;
  const r = await call(env.api, "POST", `v1/biz/${id}/members/alice.near/payout`, { token: A, body: { address: "alice.near" } });
  assert.equal(r.body.payout.address, "alice.near");
  const S = await signIn(env, "sam.near");
  const inv = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Sam", role: "signer" } });
  const sam = await call(env.api, "POST", `v1/invites/${inv.body.code}/accept`, { token: S, body: { payoutAddress: "sam.near" } });
  assert.equal(sam.body.payout.address, "sam.near", "joining with your own account as payout applies at once");
  assert.equal(sam.body.payoutPending, null);
  const r2 = await call(env.api, "POST", `v1/biz/${id}/members/alice.near/payout`, { token: A, body: { address: "alice-2.near" } });
  assert.equal(r2.body.payoutPending.address, "alice-2.near");
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/members/alice.near/payout/approve`, { token: S })).body.payout.address, "alice-2.near");
  // signer can manage subs but not invites or members
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/subs`, { token: S, body: { vendor: "Figma", amount: "15", cadence: "monthly" } })).status, 201);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/invites`, { token: S, body: { name: "X", role: "employee" } })).status, 403);
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}`, { token: S, body: { name: "X" } })).status, 403);
});

// ------------------------------------------------------------------ money records
test("subscriptions and bills: CRUD, paid advances dates, schedule, alerts, CSV, import, ask", async () => {
  clock = Date.parse("2026-01-20T12:00:00Z");
  const env = setup({ writeLimit: 1000 });
  const A = await signIn(env, "alice.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Acme", timezone: "UTC" } })).body.id;
  const P = (p) => `v1/biz/${id}/${p}`;

  const s1 = await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "Figma", amount: "45", cadence: "monthly", startDate: "2026-01-31" } });
  assert.equal(s1.status, 201);
  assert.equal(s1.body.nextDueDate, "2026-01-31");
  assert.equal(s1.body.remindDays, 7);
  assert.equal(s1.body.currency, "USDC");
  assert.equal(s1.body.status, "active");
  const fid = s1.body.id;
  for (const want of ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]) {
    const r = await call(env.api, "POST", P(`subs/${fid}/paid`), { token: A, body: { tx: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" } });
    assert.equal(r.body.nextDueDate, want);
  }
  const slack = await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "Slack", amount: 12.5, cadence: "monthly", startDate: "2025-06-15" } });
  assert.equal(slack.body.amount, "12.5");
  assert.equal(slack.body.nextDueDate, "2025-06-15", "nextDueDate starts at startDate and advances only when paid");
  for (const [body, code] of [[{ vendor: "X", amount: "0" }, "bad_amount"], [{ vendor: "X", amount: "1", cadence: "daily" }, "bad_cadence"], [{ vendor: "X", amount: "1", startDate: "2026-02-30" }, "bad_startDate"],
    [{ vendor: "X", amount: "1", startDate: "2026-02-01", endDate: "2026-01-01" }, "bad_endDate"], [{ vendor: "X", amount: "1", color: "red" }, "unknown_field"], [{ vendor: "X", amount: "1", currency: "EUR" }, "bad_currency"], [{ amount: "1" }, "bad_vendor"]]) {
    const r = await call(env.api, "POST", P("subs"), { token: A, body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error, code);
    assert.ok(r.body.message);
  }
  const sp = await call(env.api, "PATCH", P(`subs/${slack.body.id}`), { token: A, body: { nextDueDate: "2026-01-18", remindDays: 3 } });
  assert.equal(sp.body.nextDueDate, "2026-01-18");
  assert.equal((await call(env.api, "PATCH", P(`subs/${slack.body.id}`), { token: A, body: { status: "cancelled" } })).status, 400);
  assert.equal((await call(env.api, "PATCH", P("subs/s_nope12345678"), { token: A, body: { amount: "1" } })).status, 404);
  const adobe = (await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "Adobe", amount: "600", cadence: "yearly", startDate: "2025-02-01", nextDueDate: "2026-02-01", endDate: "2026-02-01" } })).body;
  assert.equal(adobe.nextDueDate, "2026-02-01");
  await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "Office Cleaner", amount: "80", cadence: "weekly", startDate: "2026-01-21", remindDays: 2, category: "Office" } });
  const tmp = (await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "Temp", amount: "1" } })).body;
  const cx = await call(env.api, "POST", P(`subs/${tmp.id}/cancel`), { token: A });
  assert.equal(cx.body.status, "cancelled");
  assert.ok(cx.body.cancelledAt);
  assert.equal((await call(env.api, "POST", P(`subs/${tmp.id}/cancel`), { token: A })).status, 409);
  assert.equal((await call(env.api, "POST", P(`subs/${tmp.id}/paid`), { token: A, body: {} })).status, 409);
  assert.equal((await call(env.api, "DELETE", P(`subs/${tmp.id}`), { token: A })).status, 200);
  assert.ok(!(await call(env.api, "GET", P("subs"), { token: A })).body.some((s) => s.id === tmp.id));

  // bills
  const landlord = (await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "Landlord", amount: "2000", dueDate: "2026-01-25" } })).body;
  assert.equal(landlord.status, "open");
  assert.equal(landlord.currency, "USDC");
  await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "Lawyer", amount: "750.25", dueDate: "2026-01-10" } });
  const eur = (await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "Printer", amount: "99", currency: "EUR", dueDate: "2026-01-22" } })).body;
  assert.equal((await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "X", amount: "1", currency: "usd", dueDate: "2026-01-22" } })).status, 400);
  assert.equal((await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "X", amount: "1" } })).status, 400);
  const paidBill = await call(env.api, "POST", P(`bills/${eur.id}/paid`), { token: A, body: { tx: "AbC123" } });
  assert.equal(paidBill.body.status, "paid");
  assert.equal(paidBill.body.paidTx, "AbC123");
  assert.ok(paidBill.body.paidAt);
  assert.equal((await call(env.api, "POST", P(`bills/${eur.id}/paid`), { token: A, body: {} })).status, 409);
  const extra = (await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "Extra", amount: "5", dueDate: "2026-01-21" } })).body;
  assert.equal((await call(env.api, "PATCH", P(`bills/${extra.id}`), { token: A, body: { status: "cancelled", amount: "6" } })).body.status, "cancelled");
  assert.equal((await call(env.api, "DELETE", P(`bills/${extra.id}`), { token: A })).status, 200);

  // payroll
  await call(env.api, "PATCH", P("members/alice.near"), { token: A, body: { name: "Alice", pay: { amount: "5000", cadence: "monthly", nextDate: "2026-01-31" } } });

  // schedule
  const sch = await call(env.api, "GET", P("schedule"), { token: A, query: { days: "14" } });
  assert.deepEqual(sch.body.map((x) => `${x.date} ${x.kind} ${x.name}`), [
    "2026-01-10 bill Lawyer", "2026-01-18 sub Slack", "2026-01-21 sub Office Cleaner", "2026-01-25 bill Landlord",
    "2026-01-28 sub Office Cleaner", "2026-01-31 pay Alice", "2026-02-01 sub Adobe",
  ]);
  assert.deepEqual(sch.body[5], { date: "2026-01-31", kind: "pay", id: "alice.near", name: "Alice", amount: "5000", overdue: false });
  assert.deepEqual(sch.body.filter((x) => x.overdue).map((x) => x.name), ["Lawyer", "Slack"]);
  const year = await call(env.api, "GET", P("schedule"), { token: A, query: { days: "366" } });
  assert.equal(year.body.filter((x) => x.name === "Adobe").length, 1, "nothing after endDate");
  assert.deepEqual(year.body.filter((x) => x.name === "Figma").map((x) => x.date).slice(0, 3), ["2026-05-31", "2026-06-30", "2026-07-31"]);
  assert.equal((await call(env.api, "GET", P("schedule"), { token: A, query: { days: "400" } })).status, 400);
  assert.equal((await call(env.api, "GET", P("schedule"), { token: A })).status, 200);

  // alerts
  const al = await call(env.api, "GET", P("alerts"), { token: A });
  assert.deepEqual(al.body.map((a) => `${a.kind}:${a.name}`).sort(), ["due:Landlord", "due:Office Cleaner", "ending:Adobe", "overdue:Lawyer", "overdue:Slack"].sort());
  assert.equal(al.body[0].kind, "overdue");
  for (const a of al.body) for (const k of ["kind", "type", "id", "name", "date", "amount", "message"]) assert.ok(k in a, k);
  // "today" is the business's today: UTC+14 is already on Jan 21
  await call(env.api, "PATCH", `v1/biz/${id}`, { token: A, body: { timezone: "Pacific/Kiritimati" } });
  const al2 = await call(env.api, "GET", P("alerts"), { token: A });
  assert.match(al2.body.find((a) => a.name === "Office Cleaner").message, /due today/);
  await call(env.api, "PATCH", `v1/biz/${id}`, { token: A, body: { timezone: "UTC" } });
  const bz = await call(env.api, "GET", `v1/biz/${id}`, { token: A });
  assert.deepEqual(bz.body.counts, { members: 1, subs: 4, bills: 2, invites: 0, alerts: 5 });

  // ask
  const ask = async (q) => (await call(env.api, "POST", P("ask"), { token: A, body: { question: q } })).body;
  const week = await ask("What's due this week?");
  assert.match(week.answer, /^2 overdue: Lawyer 750\.25 USDC, due since 2026-01-10 and Slack 12\.50 USDC, due since 2026-01-18\. 2 payments due in the next 7 days, 2,080\.00 USDC in total: tomorrow: Office Cleaner 80\.00 USDC and 2026-01-25: Landlord 2,000\.00 USDC\.$/);
  assert.equal(week.items.length, 4);
  assert.match((await ask("how much do subscriptions cost per month")).answer, /^4 active subscriptions cost 454\.17 USDC per month \(5,450\.00 USDC per year\)/);
  assert.match((await ask("what do subscriptions cost per year?")).answer, /5,450\.00 USDC per year/);
  assert.match((await ask("when is Figma due?")).answer, /^Figma is next due 2026-05-31: 45\.00 USDC, billed monthly\.$/);
  assert.match((await ask("when is the landlord due")).answer, /Landlord is due 2026-01-25: 2,000\.00 USDC/);
  assert.match((await ask("when is Alice paid")).answer, /Alice is next paid 2026-01-31/);
  assert.match((await ask("who's on payroll?")).answer, /^1 person on payroll, about 5,000\.00 USDC per month: Alice/);
  assert.match((await ask("what is overdue")).answer, /^2 payments overdue, 762\.75 USDC in total: 2026-01-10: Lawyer 750\.25 USDC and 2026-01-18: Slack 12\.50 USDC\.$/);
  assert.match((await ask("what's due today")).answer, /^2 overdue: .*\. Nothing else is due today\.$/);
  assert.match((await ask("what's the weather in Lisbon?")).answer, /^I don't know that from this workspace's data/);
  assert.equal((await call(env.api, "POST", P("ask"), { token: A, body: { question: "x".repeat(501) } })).status, 400);
  const before = (await call(env.api, "GET", P("activity"), { token: A })).body.length;
  await ask("mark Figma paid");
  assert.equal((await call(env.api, "GET", P("activity"), { token: A })).body.length, before, "ask never changes anything");

  // paid past endDate: the subscription ends
  const ad = await call(env.api, "POST", P(`subs/${adobe.id}/paid`), { token: A, body: {} });
  assert.equal(ad.body.nextDueDate, "2027-02-01");
  assert.equal((await call(env.api, "POST", P(`subs/${adobe.id}/paid`), { token: A, body: {} })).status, 409);
  assert.match((await ask("when is Adobe due")).answer, /ended on 2026-02-01/);

  // CSV
  await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "=HYPERLINK(\"http://x\")", amount: "1", notes: "a, \"quoted\"\nline" } });
  const csv = await call(env.api, "GET", P("export.csv"), { token: A, query: { what: "subs" } });
  assert.equal(csv.status, 200);
  assert.match(csv.type, /^text\/csv/);
  assert.match(csv.headers["content-disposition"], /attachment; filename="acme-subs-2026-01-20\.csv"/);
  const lines = csv.body.trim().split("\r\n");
  assert.equal(lines[0], "id,vendor,amount,currency,cadence,startDate,nextDueDate,endDate,status,category,payTo,remindDays,notes");
  assert.ok(lines.some((l) => l.includes(",Figma,45,USDC,monthly,2026-01-31,2026-05-31,")));
  assert.ok(csv.body.includes(`"'=HYPERLINK(""http://x"")"`), "formula cells are neutralised");
  assert.ok(csv.body.includes(`"a, ""quoted""\nline"`));
  const mcsv = await call(env.api, "GET", P("export.csv"), { token: A, query: { what: "members" } });
  assert.match(mcsv.body, /^accountId,name,email,role,status,joinedAt,payoutAddress,payoutPending,payAmount,payCadence,payNextDate\r\nalice\.near,Alice,,owner,active,/);
  assert.equal((await call(env.api, "GET", P("export.csv"), { token: A, query: { what: "secrets" } })).status, 400);
  assert.equal((await call(env.api, "GET", P("export.csv"), { token: A, query: { what: "bills" } })).body.split("\r\n")[0], "id,vendor,amount,currency,dueDate,status,paidAt,paidTx,notes");

  // import
  const imp = await call(env.api, "POST", P("import"), { token: A, body: { what: "subs", rows: [
    { Vendor: "Notion", Amount: "10", Cadence: "Monthly", "Start Date": "2026-01-05" },
    { vendor: "Figma", amount: "45", cadence: "monthly", startDate: "2026-01-31" },
    { vendor: "", amount: "1" },
    { vendor: "X", amount: "1", color: "red" },
    { vendor: "Old", amount: "1", status: "cancelled" },
    { id: "s_ignored", vendor: "GitHub", amount: "4", cadence: "monthly", status: "active", nextDueDate: "2026-02-03" },
  ] } });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.added, 2);
  assert.deepEqual(imp.body.skipped.map((s) => s.row), [1, 2, 3, 4]);
  assert.ok(imp.body.skipped.every((s) => typeof s.reason === "string" && s.reason));
  const subs = (await call(env.api, "GET", P("subs"), { token: A })).body;
  assert.equal(subs.find((s) => s.vendor === "Notion").nextDueDate, "2026-01-05");
  assert.equal(subs.find((s) => s.vendor === "GitHub").nextDueDate, "2026-02-03");
  const impm = await call(env.api, "POST", P("import"), { token: A, body: { what: "members", rows: [
    { accountId: "dave.near", name: "Dave", payAmount: "2500", payCadence: "biweekly", payNextDate: "2026-01-23" },
    { accountId: "alice.near", name: "Dup" },
    { name: "", role: "employee" },
    { "Account ID": "erin.near", Name: "Erin", Role: "Admin", "Payout address": "erin-pay.near" },
    { name: "dave" },
  ] } });
  // each row becomes an invite; nobody joins until they accept it themselves
  assert.deepEqual(impm.body.added.map((a) => [a.name, a.role]), [["Dave", "employee"], ["Erin", "admin"]]);
  assert.ok(impm.body.added.every((a) => a.code && a.url.endsWith(`invite=${encodeURIComponent(a.code)}`)));
  assert.deepEqual(impm.body.skipped.map((s) => [s.row, s.reason]), [[1, "already a member"], [2, "name must be 1 to 80 characters"], [4, "already invited"]]);
  const D = await signIn(env, "dave.near");
  assert.deepEqual((await call(env.api, "GET", "v1/me", { token: D })).body.memberships, [], "not a member before accepting");
  assert.equal((await call(env.api, "GET", `v1/biz/${id}`, { token: D })).status, 403);
  assert.ok(!(await call(env.api, "GET", P("members"), { token: A })).body.some((m) => m.name === "Dave" || m.name === "Erin"));
  const openInv = (await call(env.api, "GET", P("invites"), { token: A })).body;
  assert.deepEqual(openInv.map((i) => i.name).sort(), ["Dave", "Erin"]);
  assert.equal(openInv.find((i) => i.name === "Dave").payCadence, "biweekly");
  const daveCode = impm.body.added[0].code;
  assert.deepEqual((await call(env.api, "GET", `v1/invites/${daveCode}`, { token: D })).body, { bizName: "Acme", role: "employee", name: "Dave" });
  const acceptD = await call(env.api, "POST", `v1/invites/${daveCode}/accept`, { token: D, body: {} });
  assert.equal(acceptD.status, 201);
  assert.deepEqual(acceptD.body.pay, { amount: "2500", cadence: "biweekly", nextDate: "2026-01-23" });
  const meD = await call(env.api, "GET", "v1/me", { token: D });
  assert.deepEqual(meD.body.memberships, [{ bizId: id, name: "Acme", role: "employee" }]);
  assert.equal((await call(env.api, "POST", P("import"), { token: D, body: { what: "subs", rows: [] } })).status, 403);
  assert.equal((await call(env.api, "POST", P("import"), { token: A, body: { what: "bills", rows: [] } })).status, 400);
  assert.match((await ask("who is on payroll")).answer, /^2 people on payroll/);
  const sched2 = await call(env.api, "GET", P("schedule"), { token: D, query: { days: "31" } });
  assert.deepEqual(sched2.body.map((x) => x.date), ["2026-01-23", "2026-02-06", "2026-02-20"]);

  // concurrent writes all land (optimistic retries)
  const n0 = subs.length;
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => call(env.api, "POST", P("subs"), { token: A, body: { vendor: `Tool ${i}`, amount: "1", cadence: "monthly" } })));
  assert.ok(rs.every((r) => r.status === 201), rs.map((r) => r.status).join(","));
  assert.equal((await call(env.api, "GET", P("subs"), { token: A })).body.length, n0 + 8);
});

test("writes are rate limited per account", async () => {
  const env = setup({ writeLimit: 3 });
  const A = await signIn(env, "alice.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Acme" } })).body.id;
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}`, { token: A, body: { name: "B" } })).status, 200);
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}`, { token: A, body: { name: "C" } })).status, 200);
  const r = await call(env.api, "PATCH", `v1/biz/${id}`, { token: A, body: { name: "D" } });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, "rate_limited");
  assert.equal((await call(env.api, "GET", `v1/biz/${id}`, { token: A })).status, 200, "reads are not limited");
  clock += 61000;
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}`, { token: A, body: { name: "E" } })).status, 200);
});

test("unknown routes and methods", async () => {
  const env = setup();
  const A = await signIn(env, "alice.near");
  assert.equal((await call(env.api, "GET", "v1/nope", { token: A })).status, 404);
  assert.equal((await call(env.api, "PUT", "v1/me", { token: A })).status, 405);
  assert.equal((await call(env.api, "GET", "auth/challenge")).status, 405);
});

test("an overdue subscription shows once, flagged, and leads due-soon answers", async () => {
  const saved = clock;
  clock = Date.parse("2026-11-28T12:00:00Z");
  const env = setup();
  const A = await signIn(env, "alice.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Late Co" } })).body.id;
  const P = (p) => `v1/biz/${id}/${p}`;
  const s = (await call(env.api, "POST", P("subs"), { token: A, body: { vendor: "E2E Monthly", amount: "12.5", cadence: "monthly", startDate: "2026-01-31" } })).body;
  for (let i = 0; i < 2; i++) await call(env.api, "POST", P(`subs/${s.id}/paid`), { token: A, body: {} });
  const ask = async (q) => (await call(env.api, "POST", P("ask"), { token: A, body: { question: q } })).body;
  assert.equal((await ask("what's due this week")).answer, "1 overdue: E2E Monthly 12.50 USDC, due since 2026-03-31. Nothing else is due in the next 7 days.");
  await call(env.api, "POST", P("bills"), { token: A, body: { vendor: "E2E Bill", amount: "75.25", dueDate: "2026-12-01" } });
  const sch = (await call(env.api, "GET", P("schedule"), { token: A, query: { days: "60" } })).body;
  assert.deepEqual(sch.filter((x) => x.id === s.id), [{ date: "2026-03-31", kind: "sub", id: s.id, name: "E2E Monthly", amount: "12.5", overdue: true }], "one item, not one per missed cycle");
  assert.deepEqual(sch.map((x) => [x.date, x.overdue]), [["2026-03-31", true], ["2026-12-01", false]]);
  const week = await ask("what's due this week");
  assert.equal(week.answer, "1 overdue: E2E Monthly 12.50 USDC, due since 2026-03-31. 1 payment due in the next 7 days, 75.25 USDC in total: 2026-12-01: E2E Bill 75.25 USDC.");
  assert.deepEqual(week.items.map((x) => x.name), ["E2E Monthly", "E2E Bill"]);
  // once caught up, the regular cycles come back
  for (let i = 0; i < 8; i++) await call(env.api, "POST", P(`subs/${s.id}/paid`), { token: A, body: {} });
  const sch2 = (await call(env.api, "GET", P("schedule"), { token: A, query: { days: "40" } })).body.filter((x) => x.id === s.id);
  assert.deepEqual(sch2.map((x) => [x.date, x.overdue]), [["2026-11-30", false], ["2026-12-31", false]]);
  clock = saved;
});

test("member import by an admin: invites only, owner rows skipped, accounts untouched until accepted", async () => {
  const env = setup();
  const A = await signIn(env, "alice.near");
  const B = await signIn(env, "bob.near");
  const F = await signIn(env, "fay.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Acme" } })).body.id;
  const inv = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Bob", role: "admin" } });
  await call(env.api, "POST", `v1/invites/${inv.body.code}/accept`, { token: B, body: {} });
  const r = await call(env.api, "POST", `v1/biz/${id}/import`, { token: B, body: { what: "members", rows: [
    { accountId: "eve.near", name: "Eve", role: "owner" },
    { accountId: "fay.near", name: "Fay", role: "signer", email: "fay@example.com" },
  ] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.added.map((a) => [a.name, a.role]), [["Fay", "signer"]]);
  assert.deepEqual(r.body.skipped, [{ row: 0, reason: "Only an owner can invite an owner." }]);
  // fay.near was named in the row but is not a member and has no index entry
  assert.deepEqual((await call(env.api, "GET", "v1/me", { token: F })).body.memberships, []);
  assert.equal((await call(env.api, "GET", `v1/biz/${id}/members`, { token: A })).body.length, 2);
  const acc = await call(env.api, "POST", `v1/invites/${r.body.added[0].code}/accept`, { token: F, body: { name: "Fay" } });
  assert.equal(acc.body.role, "signer");
  assert.equal(acc.body.email, "fay@example.com");
  assert.deepEqual((await call(env.api, "GET", "v1/me", { token: F })).body.memberships, [{ bizId: id, name: "Acme", role: "signer" }]);
  // whoever holds the code joins as themselves: the code is single use
  const again = await call(env.api, "POST", `v1/invites/${r.body.added[0].code}/accept`, { token: A, body: {} });
  assert.equal(again.status, 404);
  const act = (await call(env.api, "GET", `v1/biz/${id}/activity`, { token: A })).body;
  assert.ok(act.some((x) => x.action === "import.members" && /Invited 1 person by import, skipped 1/.test(x.summary)));
});

test("sign-in challenges are limited per IP", async () => {
  const env = setup();
  const ch = (ip) => env.api.handle({ method: "POST", path: "auth/challenge", body: { network: "mainnet" }, headers: {}, ip });
  for (let i = 0; i < 20; i++) assert.equal((await ch("203.0.113.7")).status, 200, `challenge ${i + 1}`);
  const over = await ch("203.0.113.7");
  assert.equal(over.status, 429);
  assert.equal(over.json.error, "rate_limited");
  assert.equal((await ch("198.51.100.2")).status, 200, "another IP is not affected");
  clock += 61000;
  assert.equal((await ch("203.0.113.7")).status, 200, "the window resets after a minute");
});

test("the Node adapter takes the first x-forwarded-for hop as the client IP", async () => {
  const { nodeHandler } = await import("../lib/workspace.mjs");
  const seen = [];
  const fake = { handle: async (r) => { seen.push(r.ip); return { status: 200, json: {} }; } };
  const h = nodeHandler(fake, "/api/auth");
  const res = { setHeader() {}, end() {} };
  await h({ method: "POST", url: "/api/auth/challenge", headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1", host: "x" }, body: {} }, res);
  await h({ method: "POST", url: "/api/auth/challenge", headers: { host: "x" }, body: {}, socket: { remoteAddress: "127.0.0.1" } }, res);
  assert.deepEqual(seen, ["203.0.113.9", "127.0.0.1"]);
});

// ------------------------------------------------------------------ security review regressions
async function team(env) {
  const A = await signIn(env, "alice.near"), D = await signIn(env, "dan.near"), E = await signIn(env, "eve.near"), S = await signIn(env, "sam.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Acme" } })).body.id;
  for (const [tok, role, name] of [[D, "admin", "Dan"], [S, "signer", "Sam"], [E, "employee", "Eve"]]) {
    const inv = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name, role } });
    assert.equal((await call(env.api, "POST", `v1/invites/${inv.body.code}/accept`, { token: tok, body: {} })).status, 201);
  }
  return { A, D, E, S, id };
}

test("an admin never sees the code of an owner invite (no admin -> owner escalation)", async () => {
  const env = setup();
  const { A, D, id } = await team(env);
  const owner = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Co-founder", role: "owner" } });
  const emp = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: D, body: { name: "New hire", role: "employee" } });
  const list = (await call(env.api, "GET", `v1/biz/${id}/invites`, { token: D })).body;
  const o = list.find((i) => i.role === "owner");
  assert.ok(o, "the owner invite is still listed");
  assert.equal(o.code, null);
  assert.equal(o.url, null);
  assert.ok(!JSON.stringify(list).includes(owner.body.code), "the code appears nowhere in the admin's list");
  assert.equal(list.find((i) => i.role === "employee").code, emp.body.code, "admins still see codes of invites they may create");
  const alerts = (await call(env.api, "GET", `v1/biz/${id}/alerts`, { token: D })).body;
  assert.ok(alerts.some((a) => a.kind === "invite_open" && a.name === "Co-founder" && a.id === null));
  assert.ok(!JSON.stringify(alerts).includes(owner.body.code), "nor in the admin's alerts");
  // the owner still sees it
  assert.equal((await call(env.api, "GET", `v1/biz/${id}/invites`, { token: A })).body.find((i) => i.role === "owner").code, owner.body.code);
  assert.ok((await call(env.api, "GET", `v1/biz/${id}/alerts`, { token: A })).body.some((a) => a.id === owner.body.code));
});

test("payout approval is bound to the address the approver saw", async () => {
  const env = setup();
  const { E, S, id } = await team(env);
  const P = `v1/biz/${id}/members/eve.near/payout`;
  await call(env.api, "POST", P, { token: E, body: { address: "eve-new.near" } });
  await call(env.api, "POST", P, { token: E, body: { address: "mallory.near" } }); // swapped after the approver looked
  const stale = await call(env.api, "POST", `${P}/approve`, { token: S, body: { address: "eve-new.near" } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "payout_changed");
  const members = (await call(env.api, "GET", `v1/biz/${id}/members`, { token: S })).body;
  assert.equal(members.find((m) => m.accountId === "eve.near").payout, null, "nothing applied");
  assert.equal((await call(env.api, "POST", `${P}/reject`, { token: S, body: { address: "eve-new.near" } })).status, 409);
  const ok = await call(env.api, "POST", `${P}/approve`, { token: S, body: { address: "mallory.near" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.payout.address, "mallory.near");
});

test("an employee can't tell members from non-members through the payout route", async () => {
  const env = setup();
  const { E, id } = await team(env);
  for (const acct of ["sam.near", "nobody.near"]) {
    const r = await call(env.api, "POST", `v1/biz/${id}/members/${acct}/payout`, { token: E, body: { address: "eve.near" } });
    assert.equal(r.status, 403, acct);
  }
});

test("dates must be strings, and export ignores inherited names", async () => {
  const env = setup();
  const { A, S, E, id } = await team(env);
  for (const [path, body] of [
    ["subs", { vendor: "Figma", amount: "10", startDate: ["2026-01-01"] }],
    ["subs", { vendor: "Figma", amount: "10", nextDueDate: ["2026-01-01"] }],
    ["subs", { vendor: "Figma", amount: "10", endDate: ["2026-12-01"] }],
    ["bills", { vendor: "AWS", amount: "10", dueDate: ["2026-01-01"] }],
  ]) {
    const r = await call(env.api, "POST", `v1/biz/${id}/${path}`, { token: S, body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/eve.near`, { token: A, body: { pay: { amount: "5", cadence: "monthly", nextDate: ["2026-01-01"] } } })).status, 400);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "X", role: "employee", payAmount: "5", payNextDate: ["2026-01-01"] } })).status, 400);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/ask`, { token: A, body: { question: "what is overdue" } })).status, 200);
  for (const what of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const r = await call(env.api, "GET", `v1/biz/${id}/export.csv`, { token: A, query: { what } });
    assert.equal(r.status, 400, what);
  }
  void E;
});

test("preview deployments keep workspace data apart from production", async () => {
  const { storePrefix } = await import("../lib/workspace.mjs");
  assert.equal(storePrefix({ VERCEL: "1", VERCEL_ENV: "production", VERCEL_REGION: "iad1" }), "");
  assert.equal(storePrefix({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_REGION: "iad1" }), "preview/");
  assert.equal(storePrefix({ VERCEL_REGION: "dev1" }), "dev/");
  assert.equal(storePrefix({}), "dev/");
  assert.equal(storePrefix({ VERCEL_ENV: "preview", TAKARA_WS_PREFIX: "x/" }), "x/");
});

test("invites die with their creator's authority: removal and demotion cancel them", async () => {
  const env = setup();
  const { A, D, id } = await team(env);
  const X = await signIn(env, "xavier.near"), M = await signIn(env, "mallory.near"), N = await signIn(env, "nina.near");
  const xi = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Xavier", role: "owner" } });
  assert.equal((await call(env.api, "POST", `v1/invites/${xi.body.code}/accept`, { token: X, body: {} })).status, 201);
  // a removed admin's invite stops working
  const di = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: D, body: { name: "Sock", role: "admin" } });
  const keep = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Kept", role: "employee" } });
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/members/dan.near`, { token: A })).status, 200);
  assert.equal((await call(env.api, "POST", `v1/invites/${di.body.code}/accept`, { token: M, body: {} })).status, 404);
  assert.equal(await env.store.get(`ws/invite/${createHash("sha256").update(di.body.code).digest("hex")}.json`), null, "pointer deleted");
  assert.ok((await call(env.api, "GET", `v1/biz/${id}/invites`, { token: A })).body.some((i) => i.code === keep.body.code), "other invites stay");
  // a demoted owner's owner invite stops working; owner -> admin keeps their non-owner invites
  const xo = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: X, body: { name: "Sock 2", role: "owner" } });
  const xe = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: X, body: { name: "Hire", role: "employee" } });
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/xavier.near`, { token: A, body: { role: "admin" } })).status, 200);
  assert.equal((await call(env.api, "POST", `v1/invites/${xo.body.code}/accept`, { token: N, body: {} })).status, 404);
  const codes = (await call(env.api, "GET", `v1/biz/${id}/invites`, { token: A })).body.map((i) => i.code);
  assert.ok(codes.includes(xe.body.code) && !codes.includes(xo.body.code));
  // admin -> employee drops the rest
  assert.equal((await call(env.api, "PATCH", `v1/biz/${id}/members/xavier.near`, { token: A, body: { role: "employee" } })).status, 200);
  assert.equal((await call(env.api, "POST", `v1/invites/${xe.body.code}/accept`, { token: N, body: {} })).status, 404);
});

test("bill currency must be a string code", async () => {
  const env = setup();
  const { S, id } = await team(env);
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/bills`, { token: S, body: { vendor: "AWS", amount: "1", dueDate: "2026-02-01", currency: ["USDC"] } })).status, 400);
});

test("payout changes by someone else: owner applies, admin or signer requests, a third person approves", async () => {
  const env = setup();
  const { A, D, E, S, id } = await team(env); // alice owner, dan admin, sam signer, eve employee
  const P = (acct) => `v1/biz/${id}/members/${acct}/payout`;
  const rec = async (acct) => (await call(env.api, "GET", `v1/biz/${id}/members`, { token: A })).body.find((m) => m.accountId === acct);

  // only an owner may change an owner's address
  for (const tok of [D, S]) assert.equal((await call(env.api, "POST", P("alice.near"), { token: tok, body: { address: "sam.near" } })).status, 403);
  assert.equal((await rec("alice.near")).payout, null);
  assert.equal((await rec("alice.near")).payoutPending, null);

  // an owner changing someone else's address applies at once
  const own = await call(env.api, "POST", P("eve.near"), { token: A, body: { address: "eve.near" } });
  assert.equal(own.body.payout.address, "eve.near");
  assert.equal(own.body.payoutPending, null);

  // a signer's change for someone else waits, recording who asked
  const req = await call(env.api, "POST", P("eve.near"), { token: S, body: { address: "sam.near" } });
  assert.equal(req.status, 200);
  assert.equal(req.body.payout.address, "eve.near", "pay keeps going to the current address");
  assert.equal(req.body.payoutPending.address, "sam.near");
  assert.equal(req.body.payoutPending.requestedBy, "sam.near");
  // neither the requester nor the member may decide
  assert.equal((await call(env.api, "POST", `${P("eve.near")}/approve`, { token: S, body: {} })).status, 403);
  assert.equal((await call(env.api, "POST", `${P("eve.near")}/approve`, { token: E, body: {} })).status, 403);
  // the member is told someone else asked
  const eveAlerts = (await call(env.api, "GET", `v1/biz/${id}/alerts`, { token: E })).body;
  assert.ok(eveAlerts.some((a) => a.kind === "payout_pending" && /Sam asked to change your payout address to sam\.near/.test(a.message)));
  const samAlerts = (await call(env.api, "GET", `v1/biz/${id}/alerts`, { token: S })).body;
  assert.ok(samAlerts.some((a) => a.kind === "payout_pending" && /^You asked to change Eve's payout address/.test(a.message)));
  // a third person (the admin) rejects it
  const rej = await call(env.api, "POST", `${P("eve.near")}/reject`, { token: D, body: { address: "sam.near" } });
  assert.equal(rej.status, 200);
  assert.equal(rej.body.payout.address, "eve.near");

  // an admin's change for someone else also waits; the signer (a third person) can approve it
  const dreq = await call(env.api, "POST", P("sam.near"), { token: D, body: { address: "sam-2.near" } });
  assert.equal(dreq.body.payoutPending.requestedBy, "dan.near");
  assert.equal((await call(env.api, "POST", `${P("sam.near")}/approve`, { token: S, body: {} })).status, 403, "not the member");
  assert.equal((await call(env.api, "POST", `${P("sam.near")}/approve`, { token: D, body: {} })).status, 403, "not the requester");
  const ok = await call(env.api, "POST", `${P("sam.near")}/approve`, { token: A, body: { address: "sam-2.near" } });
  assert.equal(ok.body.payout.address, "sam-2.near");

  // a member's own change still waits
  const self = await call(env.api, "POST", P("dan.near"), { token: D, body: { address: "dan-2.near" } });
  assert.equal(self.body.payoutPending.requestedBy, "dan.near");
  assert.equal((await call(env.api, "POST", `${P("dan.near")}/approve`, { token: D, body: {} })).status, 403);
  assert.equal((await call(env.api, "POST", `${P("dan.near")}/approve`, { token: S, body: {} })).status, 200);

  const act = (await call(env.api, "GET", `v1/biz/${id}/activity`, { token: A })).body;
  assert.ok(act.some((x) => x.action === "payout.request" && x.summary === "Sam asked to change Eve's payout address to sam.near"));
});

test("with nobody else able to approve, an owner decides", async () => {
  const env = setup();
  const A = await signIn(env, "alice.near"), S = await signIn(env, "sam.near");
  const id = (await call(env.api, "POST", "v1/biz", { token: A, body: { name: "Duo" } })).body.id;
  const inv = await call(env.api, "POST", `v1/biz/${id}/invites`, { token: A, body: { name: "Sam", role: "signer" } });
  await call(env.api, "POST", `v1/invites/${inv.body.code}/accept`, { token: S, body: {} });
  // alice's own change waits for sam; sam leaves before deciding; alice can then decide it herself
  assert.equal((await call(env.api, "POST", `v1/biz/${id}/members/alice.near/payout`, { token: A, body: { address: "alice-2.near" } })).body.payoutPending.address, "alice-2.near");
  assert.equal((await call(env.api, "DELETE", `v1/biz/${id}/members/sam.near`, { token: A })).status, 200);
  const ok = await call(env.api, "POST", `v1/biz/${id}/members/alice.near/payout/approve`, { token: A, body: { address: "alice-2.near" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.payout.address, "alice-2.near");
});

test("emergency fund goal: owners and admins set reserveTargetDays 0 to 730; null or 0 clears it", async () => {
  const env = setup();
  const { A, D, S, E, id } = await team(env);
  const B = `v1/biz/${id}`;
  const created = (await call(env.api, "GET", B, { token: A })).body.business;
  assert.equal("reserveTargetDays" in created, false, "no goal until an owner sets one");
  assert.equal((await call(env.api, "PATCH", B, { token: A, body: { reserveTargetDays: 90 } })).body.reserveTargetDays, 90);
  assert.equal((await call(env.api, "GET", B, { token: S })).body.business.reserveTargetDays, 90, "a signer reads it");
  assert.equal((await call(env.api, "PATCH", B, { token: D, body: { reserveTargetDays: 730 } })).body.reserveTargetDays, 730, "an admin may set it");
  for (const bad of [-1, 731, 30.5, "30", [30], { d: 30 }, true, Number.NaN]) {
    const r = await call(env.api, "PATCH", B, { token: A, body: { reserveTargetDays: bad } });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.error, "bad_reserveTargetDays");
  }
  assert.equal((await call(env.api, "PATCH", B, { token: S, body: { reserveTargetDays: 10 } })).status, 403, "a signer can't change it");
  assert.equal((await call(env.api, "PATCH", B, { token: E, body: { reserveTargetDays: 10 } })).status, 403, "an employee can't change it");
  assert.equal("reserveTargetDays" in (await call(env.api, "GET", B, { token: E })).body.business, false, "an employee doesn't see it");
  assert.equal("reserveTargetDays" in (await call(env.api, "PATCH", B, { token: A, body: { reserveTargetDays: 0 } })).body, false, "0 clears it");
  await call(env.api, "PATCH", B, { token: A, body: { reserveTargetDays: 60 } });
  assert.equal("reserveTargetDays" in (await call(env.api, "PATCH", B, { token: A, body: { reserveTargetDays: null } })).body, false, "null clears it");
  assert.equal((await call(env.api, "PATCH", B, { token: A, body: { name: "Acme 2" } })).body.name, "Acme 2", "other fields still patch alone");
});
