// Workspace document store. One interface, two drivers:
//   - Vercel Blob (production): private blobs, one JSON document per key, conditional writes by ETag.
//   - Local JSON file (dev and tests): .data/workspaces.json, same semantics in one process.
// An optional AES-256-GCM layer (encrypted()) wraps either driver; production always uses it.
//
// Interface (all async):
//   get(key)                          -> { value, etag } | null   (expired documents read as missing)
//   put(key, value, { ifMatch, create, ttlMs }) -> { etag }        (throws ConflictError on a lost race)
//   del(key, { ifMatch })             -> true | false               (false: nothing there, or the ETag moved)
//   list(prefix)                      -> [key]
// update(store, key, fn) is the optimistic read-modify-write loop every mutation goes through.
import { readFileSync, writeFileSync, renameSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export class ConflictError extends Error {
  constructor(msg = "write conflict") { super(msg); this.conflict = true; }
}

// Documents carry an optional expiry. Stored shape: { v: value, exp?: epoch ms }.
const wrap = (value, ttlMs, now) => (ttlMs ? { v: value, exp: now + ttlMs } : { v: value });
const unwrap = (env, now) => (!env || (env.exp && env.exp <= now) ? null : env.v);

// ------------------------------------------------------------------ file driver
export function createFileStore(path, { now = () => Date.now() } = {}) {
  // Re-read on every operation: `vercel dev` runs each function in its own process.
  let data = null; // key -> { env, etag }
  let stamp = null;
  const load = () => {
    let st = null;
    try { const f = statSync(path); st = `${f.mtimeMs}:${f.size}`; } catch { st = "none"; }
    if (data && st === stamp) return data;
    stamp = st;
    data = {};
    if (st !== "none") { try { data = JSON.parse(readFileSync(path, "utf8")).docs ?? {}; } catch { data = {}; } }
    return data;
  };
  const save = () => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ docs: data }));
    renameSync(tmp, path);
    try { const f = statSync(path); stamp = `${f.mtimeMs}:${f.size}`; } catch { stamp = null; }
  };
  const live = (key) => { const d = load()[key]; return d && unwrap(d.env, now()) !== null ? d : null; };
  return {
    driver: "file",
    async get(key) { const d = live(key); return d ? { value: unwrap(d.env, now()), etag: d.etag } : null; },
    async put(key, value, { ifMatch, create, ttlMs } = {}) {
      const cur = live(key);
      if (create && cur) throw new ConflictError("exists");
      if (ifMatch && (!cur || cur.etag !== ifMatch)) throw new ConflictError("etag mismatch");
      const etag = randomBytes(8).toString("hex");
      load()[key] = { env: wrap(value, ttlMs, now()), etag };
      save();
      return { etag };
    },
    async del(key, { ifMatch } = {}) {
      const cur = live(key);
      if (!cur || (ifMatch && cur.etag !== ifMatch)) return false;
      delete load()[key];
      save();
      return true;
    },
    async list(prefix) { return Object.keys(load()).filter((k) => k.startsWith(prefix) && live(k)); },
  };
}

// ------------------------------------------------------------------ Vercel Blob driver
// @vercel/blob is loaded on first use, so tests and the file driver need no install.
export function createBlobStore({ token, prefix = "", now = () => Date.now() } = {}) {
  const P = (key) => prefix + key; // optional namespace, e.g. to keep a test run apart
  let sdk;
  const lib = async () => (sdk ??= await import("@vercel/blob"));
  const base = { access: "private", contentType: "application/json", addRandomSuffix: false, cacheControlMaxAge: 60, token };
  const isConflict = (e) => e?.name === "BlobPreconditionFailedError" || e?.constructor?.name === "BlobPreconditionFailedError" || /already exists|precondition failed/i.test(String(e?.message));
  return {
    driver: "blob",
    async get(key) {
      const { get } = await lib();
      const r = await get(P(key), { access: "private", useCache: false, token });
      if (!r || r.statusCode !== 200) return null;
      const env = JSON.parse(await new Response(r.stream).text());
      const value = unwrap(env, now());
      // A compressed response carries a weak ETag (W/"..."); conditional writes need the strong one.
      return value === null ? null : { value, etag: String(r.blob.etag).replace(/^W\//, "") };
    },
    async put(key, value, { ifMatch, create, ttlMs } = {}) {
      const { put } = await lib();
      const opts = { ...base, allowOverwrite: !create };
      if (ifMatch) opts.ifMatch = ifMatch;
      // Blob deletes it on its own a day after it expires (nonces, invite pointers), so they don't pile up.
      if (ttlMs) opts.ttlDays = Math.min(730, Math.ceil(ttlMs / 86400000) + 1);
      try {
        const r = await put(P(key), JSON.stringify(wrap(value, ttlMs, now())), opts);
        return { etag: r.etag };
      } catch (e) {
        if (isConflict(e)) throw new ConflictError(create ? "exists" : "etag mismatch");
        throw e;
      }
    },
    async del(key, { ifMatch } = {}) {
      const { del } = await lib();
      try { await del(P(key), ifMatch ? { ifMatch, token } : { token }); return true; }
      catch (e) { if (isConflict(e) || /does not exist|not found/i.test(String(e?.message))) return false; throw e; }
    },
    async list(prefix_) {
      const { list } = await lib();
      const keys = [];
      let cursor;
      do {
        const r = await list({ prefix: P(prefix_), cursor, token, limit: 1000 });
        keys.push(...r.blobs.map((b) => b.pathname.slice(prefix.length)));
        cursor = r.hasMore ? r.cursor : undefined;
      } while (cursor);
      return keys;
    },
  };
}

// ------------------------------------------------------------------ encryption layer
// AES-256-GCM per document, key = HKDF-SHA256(TAKARA_SESSION_SECRET, info "takara-ws-v1").
// The document key is the additional authenticated data, so a ciphertext can't be moved to
// another key. Rotating the secret makes every stored document unreadable (a 500, not "missing").
export function encryptionKey(secret) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(String(secret)), Buffer.alloc(0), "takara-ws-v1", 32));
}

export function encrypted(store, secret) {
  const key = encryptionKey(secret);
  const seal = (k, value) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from(k));
    const ct = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
    return { enc: "v1", iv: iv.toString("base64"), ct: ct.toString("base64"), tag: c.getAuthTag().toString("base64") };
  };
  const open = (k, doc) => {
    if (!doc || doc.enc !== "v1") throw Object.assign(new Error("workspace document is not encrypted with the current format"), { status: 500, code: "store_unreadable" });
    try {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(doc.iv, "base64"));
      d.setAAD(Buffer.from(k));
      d.setAuthTag(Buffer.from(doc.tag, "base64"));
      return JSON.parse(Buffer.concat([d.update(Buffer.from(doc.ct, "base64")), d.final()]).toString("utf8"));
    } catch {
      throw Object.assign(new Error("workspace document could not be decrypted (was TAKARA_SESSION_SECRET changed?)"), { status: 500, code: "store_unreadable" });
    }
  };
  return {
    driver: `${store.driver}+aes`,
    async get(k) { const r = await store.get(k); return r ? { value: open(k, r.value), etag: r.etag } : null; },
    put: (k, value, o) => store.put(k, seal(k, value), o),
    del: (k, o) => store.del(k, o),
    list: (p) => store.list(p),
  };
}

// ------------------------------------------------------------------ optimistic update
/**
 * Read-modify-write with conditional put, retried on a lost race. fn(value|null) returns
 * { value, result } to write, or { result } alone to write nothing. It may throw HTTP errors.
 */
export async function update(store, key, fn, { retries = 6, ttlMs } = {}) {
  for (let i = 0; ; i++) {
    const cur = await store.get(key);
    const out = await fn(cur ? structuredClone(cur.value) : null);
    if (!out || !("value" in out)) return out?.result;
    try {
      if (out.value === null) { if (cur) { if (!(await store.del(key, { ifMatch: cur.etag }))) throw new ConflictError(); } }
      else await store.put(key, out.value, cur ? { ifMatch: cur.etag, ttlMs } : { create: true, ttlMs });
      return out.result;
    } catch (e) {
      if (!e.conflict || i >= retries) {
        if (e.conflict) throw Object.assign(new Error("Too many people are changing this at once. Try again."), { status: 409, code: "busy" });
        throw e;
      }
      await new Promise((ok) => setTimeout(ok, 40 * (i + 1) + Math.random() * 60));
    }
  }
}
