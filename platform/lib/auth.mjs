// Wallet sign-in (NEP-413) and sessions for the workspace API. Zero dependencies.
//   challenge -> the wallet signs { message, nonce, recipient } -> verify -> HMAC session token.
// Never log tokens, signatures or secrets.
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as edVerify } from "node:crypto";
import { NETWORK_IDS, rpc, accountExists } from "./networks.mjs";

export const AUTH_MESSAGE = "Sign in to Takara AI";
export const AUTH_RECIPIENT = process.env.TAKARA_AUTH_RECIPIENT || "takara-ai.vercel.app";
export const NONCE_TTL_MS = 10 * 60 * 1000;
export const SESSION_TTL_S = 7 * 24 * 3600;

export const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });

// ------------------------------------------------------------------ secret
let devSecret = null;
/**
 * True on a deployed Vercel function (production or preview) or with NODE_ENV=production.
 * `vercel dev` sets VERCEL_REGION=dev1 and neither VERCEL nor VERCEL_ENV, so it counts as local.
 */
export const isProduction = () => {
  const e = process.env;
  if (e.VERCEL_ENV === "development" || e.VERCEL_REGION === "dev1") return false;
  return ["production", "preview"].includes(e.VERCEL_ENV) || e.VERCEL === "1" || !!e.VERCEL_REGION || e.NODE_ENV === "production";
};
/** The configured session secret, or a per-process random one in local dev. Throws 500 in production without one. */
export function sessionSecret() {
  const s = process.env.TAKARA_SESSION_SECRET;
  if (s && s.length >= 16) return { secret: s, configured: true };
  if (isProduction()) throw httpError(500, "not_configured", "Sign-in isn't configured on this deployment (TAKARA_SESSION_SECRET is missing).");
  if (!devSecret) {
    devSecret = randomBytes(32).toString("hex");
    console.warn("[takara] TAKARA_SESSION_SECRET is not set: using a random per-process secret. Sessions end when this process stops.");
  }
  return { secret: devSecret, configured: false };
}

// ------------------------------------------------------------------ encodings
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58Decode(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error("bad base58"); n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of s) { if (c !== "1") break; bytes.unshift(0); }
  return Buffer.from(bytes);
}
export function base58Encode(buf) {
  let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "0"));
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; out = "1" + out; }
  return out;
}
const b64url = (buf) => Buffer.from(buf).toString("base64url");

/** "ed25519:<base58>" -> 32 raw bytes, or null. */
export function parsePublicKey(pk) {
  const m = /^ed25519:([1-9A-HJ-NP-Za-km-z]{32,50})$/.exec(String(pk || ""));
  if (!m) return null;
  try { const b = base58Decode(m[1]); return b.length === 32 ? b : null; } catch { return null; }
}

/** Signature as base64 (NEP-413) or base58, optionally "ed25519:"-prefixed -> 64 bytes, or null. */
export function parseSignature(sig) {
  const s = String(sig || "").replace(/^ed25519:/, "");
  if (!s || s.length > 200) return null;
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 64) return b;
  }
  try { const b = base58Decode(s); return b.length === 64 ? b : null; } catch { return null; }
}

// ------------------------------------------------------------------ NEP-413
const borshString = (s) => { const b = Buffer.from(s, "utf8"); const len = Buffer.alloc(4); len.writeUInt32LE(b.length); return Buffer.concat([len, b]); };

/** sha256(borsh(u32 2^31+413) || borsh({message, nonce[32], recipient, callbackUrl: Option<string>})) */
export function nep413Hash({ message, nonce, recipient, callbackUrl = null }) {
  if (nonce.length !== 32) throw new Error("nonce must be 32 bytes");
  const tag = Buffer.alloc(4);
  tag.writeUInt32LE(2 ** 31 + 413);
  const cb = callbackUrl == null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), borshString(callbackUrl)]);
  const payload = Buffer.concat([borshString(message), Buffer.from(nonce), borshString(recipient), cb]);
  return createHash("sha256").update(Buffer.concat([tag, payload])).digest();
}

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
export function ed25519Verify(pub32, msg, sig64) {
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, pub32]), format: "der", type: "spki" });
    return edVerify(null, msg, key, sig64);
  } catch { return false; }
}

/** Default on-chain key check: is publicKey a FullAccess key of accountId on network? */
export async function rpcKeyCheck(network, accountId, publicKey) {
  const down = () => httpError(502, "chain_unreachable", `Couldn't check your key on NEAR ${network}. Try again.`);
  let r;
  try {
    r = await rpc(network, "query", { request_type: "view_access_key", finality: "final", account_id: accountId, public_key: publicKey });
  } catch (e) {
    // Newer RPCs throw UNKNOWN_ACCESS_KEY / UNKNOWN_ACCOUNT; older ones return { error: "... does not exist ..." }.
    if (!/UNKNOWN_ACCOUNT|UNKNOWN_ACCESS_KEY|does not exist/i.test(JSON.stringify(e.rpc ?? e.message))) throw down();
    r = null;
  }
  if (r && !r.error) return r.permission === "FullAccess";
  // A never-funded implicit account has no on-chain record yet; its id IS its public key, so that
  // key controls it. Once the account exists, only its real access keys count.
  const raw = parsePublicKey(publicKey);
  if (raw && /^[0-9a-f]{64}$/.test(accountId) && raw.toString("hex") === accountId) {
    const exists = await accountExists(network, accountId);
    if (exists === null) throw down();
    return exists === false;
  }
  return false;
}

// ------------------------------------------------------------------ account ids
const NAMED = /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/;
/** Valid NEAR account for this network: *.near (mainnet) / *.testnet (testnet), or 64-hex implicit. */
export function validAccountId(network, id) {
  if (typeof id !== "string") return false;
  if (/^[0-9a-f]{64}$/.test(id)) return true;
  if (id.length < 2 || id.length > 64 || !NAMED.test(id)) return false;
  return network === "mainnet" ? id.endsWith(".near") : network === "testnet" ? id.endsWith(".testnet") : false;
}

// ------------------------------------------------------------------ sessions
export function signSession({ acct, net }, secret, nowMs = Date.now()) {
  const body = b64url(JSON.stringify({ acct, net, exp: Math.floor(nowMs / 1000) + SESSION_TTL_S }));
  return `${body}.${b64url(createHmac("sha256", secret).update(body).digest())}`;
}

/** { acct, net } from a valid token, else null. */
export function readSession(token, secret, nowMs = Date.now()) {
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ""));
  if (!m) return null;
  const want = createHmac("sha256", secret).update(m[1]).digest();
  const got = Buffer.from(m[2], "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")); } catch { return null; }
  if (!p || typeof p.exp !== "number" || p.exp * 1000 <= nowMs) return null;
  if (!NETWORK_IDS.includes(p.net) || !validAccountId(p.net, p.acct)) return null;
  return { acct: p.acct, net: p.net };
}

// ------------------------------------------------------------------ challenge / verify
const nonceKey = (nonceBytes) => `ws/nonce/${Buffer.from(nonceBytes).toString("hex")}.json`;

export async function createChallenge(store, body, nowMs = Date.now()) {
  strictKeys(body, ["network"]);
  const network = body.network;
  if (!NETWORK_IDS.includes(network)) throw httpError(400, "bad_network", `network must be one of: ${NETWORK_IDS.join(", ")}`);
  const nonce = randomBytes(32);
  await store.put(nonceKey(nonce), { network, expiresAt: new Date(nowMs + NONCE_TTL_MS).toISOString() }, { create: true, ttlMs: NONCE_TTL_MS });
  return { nonce: nonce.toString("base64"), message: AUTH_MESSAGE, recipient: AUTH_RECIPIENT };
}

/** Checks the signed challenge; returns { acct, net }. keyCheck(network, accountId, publicKey) -> bool. */
export async function verifyChallenge(store, body, { keyCheck = rpcKeyCheck } = {}) {
  strictKeys(body, ["network", "accountId", "publicKey", "signature", "nonce"]);
  const { network, accountId, publicKey, signature, nonce } = body;
  if (!NETWORK_IDS.includes(network)) throw httpError(400, "bad_network", `network must be one of: ${NETWORK_IDS.join(", ")}`);
  if (!validAccountId(network, accountId)) throw httpError(400, "bad_account", `"${String(accountId).slice(0, 70)}" isn't a valid NEAR ${network} account`);
  const nonceBytes = typeof nonce === "string" && /^[A-Za-z0-9+/_-]{43}=?$/.test(nonce) ? Buffer.from(nonce.replace(/-/g, "+").replace(/_/g, "/"), "base64") : null;
  if (!nonceBytes || nonceBytes.length !== 32) throw httpError(400, "bad_nonce", "nonce must be the base64 nonce from /api/auth/challenge");
  // Single use: read, then delete with the ETag we read. A second verify loses the delete.
  const doc = await store.get(nonceKey(nonceBytes));
  if (!doc || !(await store.del(nonceKey(nonceBytes), { ifMatch: doc.etag }))) throw httpError(401, "nonce_invalid", "This sign-in request expired or was already used. Start again.");
  if (doc.value.network !== network) throw httpError(401, "nonce_invalid", "This sign-in request was made for another network. Start again.");
  const pub = parsePublicKey(publicKey);
  if (!pub) throw httpError(400, "bad_public_key", "publicKey must be ed25519:<base58>");
  const sig = parseSignature(signature);
  if (!sig) throw httpError(400, "bad_signature", "signature must be a 64-byte ed25519 signature (base64)");
  const hash = nep413Hash({ message: AUTH_MESSAGE, nonce: nonceBytes, recipient: AUTH_RECIPIENT });
  if (!ed25519Verify(pub, hash, sig)) throw httpError(401, "bad_signature", "The signature doesn't match this sign-in request.");
  if (!(await keyCheck(network, accountId, publicKey))) throw httpError(401, "key_not_full_access", `That key isn't a full-access key of ${accountId} on NEAR ${network}.`);
  return { acct: accountId, net: network };
}

export function strictKeys(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw httpError(400, "bad_body", "Send a JSON object.");
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) throw httpError(400, "unknown_field", `Unknown field${extra.length > 1 ? "s" : ""}: ${extra.slice(0, 5).join(", ")}`);
}
