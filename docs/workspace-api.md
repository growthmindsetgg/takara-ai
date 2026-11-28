# Workspace API: real signup, team, subscriptions (v1)

Founder's decision, 2026-11-28: a business signs up and runs everything in a saved workspace. That covers its team, payroll schedule, subscriptions, bills, due dates and alerts. Connecting an on-chain treasury is an optional, real step: the owner links an existing Takara treasury contract, and the app checks on chain that the signed-in account is one of its owners. Deploying a new treasury per business is out of scope for v1.

**No placeholders.** Every screen either works against this API or is removed. A new wallet lands in an empty workspace of its own, never in the demo company. The demo company, Fixture Co on mainnet `treasury.takara-ai-hq.near`, stays reachable as a read-only "demo" at `/app?demo=1`.

Workspace data is private and stays off the public chain.

## Storage

- `platform/lib/store.mjs` is one interface, `get / set / del / list(prefix) / incr`, with two drivers.
  - **Upstash Redis REST:** selected when `KV_REST_API_URL` and `KV_REST_API_TOKEN` are set, or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. It uses plain `fetch` and needs no SDK.
  - **Local JSON file:** `.data/workspaces.json`, for dev and tests.
- All values are JSON.

**Keys**

| Key | Value |
|---|---|
| `biz:{id}` | Business record |
| `biz:{id}:members` | `[Member]` |
| `biz:{id}:subs` | `[Subscription]` |
| `biz:{id}:bills` | `[Bill]` |
| `biz:{id}:log` | `[Activity]`, newest first, capped at 500 |
| `acct:{network}:{accountId}` | `[{bizId, role}]` |
| `invite:{code}` | `{bizId, role, name, email, payAmount, payCadence, expiresAt, createdBy}`; TTL 7 days |
| `nonce:{nonce}` | Single use; TTL 10 min |

## Auth: NEP-413 wallet sign-in

1. `POST /api/auth/challenge {network}` returns `{nonce (base64, 32 bytes), message: "Sign in to Takara AI", recipient: "takara-ai.vercel.app"}`. The nonce is stored server-side.
2. The wallet signs the challenge with `signMessage({message, recipient, nonce})`. near-connect wallets support this; the client passes the nonce as a Uint8Array.
3. `POST /api/auth/verify {network, accountId, publicKey, signature, nonce}`:
   - Check the nonce exists, then delete it.
   - Verify the ed25519 signature over `sha256(borsh(2^31+413 as u32 LE tag) ‖ borsh({message, nonce[32], recipient, callbackUrl: Option<string>=None}))`.
   - Confirm via RPC that `publicKey` is a **FullAccess** key of `accountId` on `network`, using `view_access_key` with the FastNEAR RPC from `platform/lib/networks.mjs`.
   - Return `{token, accountId, network, memberships}`.
4. The token is an HMAC-SHA256 signed session, `base64url(json{acct, net, exp}) + "." + sig`, using `TAKARA_SESSION_SECRET` and lasting 7 days. Send it as `Authorization: Bearer <token>`.
5. **Every** workspace route checks the token and the caller's membership and role. A non-member gets 403 and an unknown business gets 404. Never trust `accountId` from the request body.

**Roles** (one per member)

| Role | Can do |
|---|---|
| `owner` | Everything. A business always has at least one owner. |
| `admin` | Everything except removing owners, deleting the business and changing roles of owners |
| `signer` | Manage subscriptions and bills; request and approve payout-address changes (never an owner's) |
| `employee` | Read their own member record, pay schedule and alerts; change their own payout address, which goes to `pending` until an owner, admin or signer approves it; read business name only |

## Records

```
Business     { id, name, network, country?, currency:"USDC", timezone (IANA, default "UTC"), createdAt, createdBy,
               reserveTargetDays?,   // emergency fund goal set by an owner or admin: whole days of planned costs, 1 to 730
               treasury: null | { contract, linkedAt, linkedBy } }
Member       { accountId, name, email?, role, status: "active", joinedAt, invitedBy?,
               payout: { chain:"near", token:"USDC", address } | null,
               payoutPending: { address, requestedAt, requestedBy } | null,   // requestedBy missing on older records = the member
               pay: { amount, cadence:"weekly"|"biweekly"|"monthly", nextDate:"YYYY-MM-DD" } | null }
Subscription { id, vendor, amount, currency:"USDC", cadence:"weekly"|"monthly"|"quarterly"|"yearly",
               startDate, nextDueDate, endDate?:"YYYY-MM-DD", status:"active"|"cancelled", cancelledAt?,
               category?, payTo?, remindDays (default 7), notes?, createdAt, createdBy }
Bill         { id, vendor, amount, currency, dueDate, status:"open"|"paid"|"cancelled", paidAt?, paidTx?, notes?, createdAt, createdBy }
Activity     { at, actor, action, summary }
```

- **Dates** are `YYYY-MM-DD` in the business timezone.
- **Advancing a due date** keeps the anchor day: a subscription that started on Jan 31 falls due Feb 28, then Mar 31.
- `nextDueDate` advances when a cycle is marked paid. A subscription past `endDate` counts as ended.
- **Amounts** are decimal strings with up to 6 decimals.
- **`reserveTargetDays`** is optional and is never set on create. PATCH takes a JSON whole number from 0 to 730; `0` or `null` removes the goal. Strings, fractions and arrays get `400 bad_reserveTargetDays`. The Treasury page compares it with how many days of the next 30 days' planned costs the treasury balance covers. Takara never computes the goal itself. An employee's view of the business leaves it out.

## Routes

`vercel.json` rewrites `/api/v1/(.*)` to one router function, `api/v1.js`. All bodies are JSON.

```
POST   /api/auth/challenge
POST   /api/auth/verify
GET    /api/v1/me                                 → { accountId, network, memberships:[{bizId, name, role}] }
POST   /api/v1/biz            {name, timezone?, country?}  → Business (caller = owner)
GET    /api/v1/biz/:id                            → { business, me: Member, counts }
PATCH  /api/v1/biz/:id        {name?, timezone?, country?, reserveTargetDays?}  (owner/admin)
DELETE /api/v1/biz/:id                            (owner)
POST   /api/v1/biz/:id/treasury {contract}        (owner) verifies on chain caller ∈ owners → links
DELETE /api/v1/biz/:id/treasury                   (owner)
GET    /api/v1/biz/:id/members                    (owner/admin/signer: all; employee: self only)
POST   /api/v1/biz/:id/invites {name, email?, role, payAmount?, payCadence?, payNextDate?} → { code, url }  (owner/admin)
GET    /api/v1/biz/:id/invites                    (owner/admin; an admin gets owner invites with code and url null)  · DELETE /api/v1/biz/:id/invites/:code
GET    /api/v1/invites/:code                      (signed-in) → { bizName, role, name }  (no other biz data)
POST   /api/v1/invites/:code/accept {name, payoutAddress?}  → Member; adds acct index; invite deleted
PATCH  /api/v1/biz/:id/members/:acct {role?, pay?, name?}   (owner/admin; owners only by owners)
DELETE /api/v1/biz/:id/members/:acct              (owner/admin; cannot remove last owner)
                                                   Removing a member, or changing their role, cancels the open invites they created that their new role couldn't create.
POST   /api/v1/biz/:id/members/:acct/payout {address}       (self → pending; owner for someone else → applies; admin/signer for someone else → pending; an owner's address: owners only)
POST   /api/v1/biz/:id/members/:acct/payout/approve | /reject {address?}   (owner/admin/signer who is neither the requester nor the member; if nobody qualifies, an owner; address = the pending address reviewed, 409 payout_changed if it moved)
GET/POST          /api/v1/biz/:id/subs        · PATCH/DELETE /api/v1/biz/:id/subs/:sid
POST   /api/v1/biz/:id/subs/:sid/cancel  · POST /api/v1/biz/:id/subs/:sid/paid {tx?}  (advances nextDueDate)
GET/POST          /api/v1/biz/:id/bills       · PATCH/DELETE /api/v1/biz/:id/bills/:bid
POST   /api/v1/biz/:id/bills/:bid/paid {tx?}
GET    /api/v1/biz/:id/schedule?days=60           → [{date, kind:"sub"|"bill"|"pay", id, name, amount}] sorted; employee: own pay only
GET    /api/v1/biz/:id/alerts                     → computed: due within remindDays, overdue, ending within 14 days, pending payout approvals, open invites
GET    /api/v1/biz/:id/activity
GET    /api/v1/biz/:id/export.csv?what=subs|bills|members
POST   /api/v1/biz/:id/import {what:"members"|"subs", rows:[...]}  → {added, skipped:[{row, reason}]}   (owner/admin)
POST   /api/v1/biz/:id/ask {question}             → plain-language answer from this workspace's data only (read-only)
```

## Validation

- Names are 1–80 characters. `accountId` must be a valid NEAR account: named `*.near` or `*.testnet` matching the network, or a 64-hex implicit account.
- Amounts are greater than 0 and at most 1e9. Dates are real calendar dates.
- Reject unknown fields. Errors return `{error: code, message}` with 400, 401, 403, 404 or 409.
- Rate limit: 60 writes per account per minute, kept in the store.

## E2E gate

`scripts/e2e-workspace.mjs` is the acceptance test for this contract. It has no dependencies.

```
node scripts/e2e-workspace.mjs --base <url> --network testnet [--check-placeholders]
node scripts/e2e-workspace.mjs --self-test     # offline: base58, borsh tag/layout, sha256, key load + sign/verify
```

- **Sign-in is real.** For each account the script reads its full-access key from `~/.near-credentials/<network>/<account>.json`, signs the NEP-413 challenge locally and sends `{network, accountId, publicKey, signature (base64, 64 bytes), nonce}`. Private keys and session tokens are never sent elsewhere or printed. It refuses to sign a challenge whose `message` or `recipient` differs from the values above.
- **Accounts** (testnet default; override with `--accounts a,b,c`): A owner `takara-ai-hq.testnet`, B employee `signer.takara-ai-hq.testnet`, C outsider `agent.takara-ai-hq.testnet`. All three keys are FullAccess on chain.
- **Steps:** sign-in (plus nonce replay refused) → A starts empty and creates `E2E Test Co <timestamp>` → monthly sub from 2026-01-31 must start at `nextDueDate` 2026-01-31 and advance to 02-28 then 03-31 when marked paid; a yearly sub with `endDate`; a bill due in 3 days → schedule, alerts (bill and overdue sub) and CSV export → invite B as employee (invite read shows only `bizName`, `role`, `name`), B accepts, B's `/me` → employee limits (members = self only, subs/bills/export/PATCH 403, schedule is own pay only, payout change stays pending, self-approve 403, owner approval applies it) → C gets 403/404 on every biz route, including writes and DELETE, and cannot accept a used or revoked invite → last owner removal 409, no/invalid/tampered token 401, a real key that isn't on the account 401, unknown biz 404 → `ask "what's due this week"` must name the bill → a fresh sign-in still sees all data → A deletes the business, and it leaves B's and A's memberships.
- **Placeholders:** `--check-placeholders` requires `GET <base>/app` to return the app's HTML with none of the markers below. On a localhost base it falls back to `/`, where the local server serves the app. The markers are `pvtag`, `>Preview<`, `HOW[`, `data-how`.
- **Output:** every check prints PASS or FAIL with a reason, and the run ends with a list of failures giving the exact request and response. Exit 0 only with zero FAILs. The business is deleted even when a step fails. Leftover `E2E Test Co …` businesses that A owns from a crashed run are deleted before step 2, and any other membership of A counts as a FAIL.

## Run locally

The workspace API is mounted in the local dashboard server, next to the existing `/api/*` routes:

```
npm run dashboard                       # = node backend/server.mjs -> http://localhost:8787
                                        #   /api/auth/*, /api/v1/*  (the app page is served at /)
PORT=8799 node backend/server.mjs       # another port
TAKARA_WS_FILE=/tmp/ws.json npm run dashboard   # another store file (default .data/workspaces.json)
```

- **Store:** the JSON file `.data/workspaces.json` (git-ignored). Delete it to start over.
- **Sessions:** without `TAKARA_SESSION_SECRET` the server makes a random secret per process and logs a warning, so a restart signs everyone out. Set any 32+ character value to keep sessions across restarts; the file store is then encrypted with it too.
- **Sign-in is real:** `/api/auth/verify` checks the key on chain through FastNEAR (implicit-account rule: Deviations 14).
- **Invite links** point at `http://localhost:8787/?invite=<code>` locally and at `https://<host>/app?invite=<code>` when hosted. `TAKARA_APP_URL` overrides the base.
- **`vercel dev`** (from `platform/`) also works. It routes the same functions through the `vercel.json` rewrite. With the project's pulled env (Blob token and session secret) it uses the real Blob store, but under the `dev/` prefix, never the production paths. Set `TAKARA_WS_PREFIX` to choose another prefix.
- **Tests:** `cd platform && npm test`, which runs `node --test test/workspace.test.mjs`. It uses the file store in a temp dir and a mocked RPC.
- **Gate:** `node scripts/e2e-workspace.mjs --base http://localhost:8787 --network testnet`. It passes against the local server (file store) and under `vercel dev` (real Blob, namespaced).

## Deviations

These are changes from the contract above. Routes and record shapes are unchanged.

1. **Storage is Vercel Blob, not Upstash Redis.** There is no Redis; this was the founder's decision of 2026-11-28.
   - The production driver uses `@vercel/blob@2.9.0` with `access: "private"`. It is selected when `BLOB_READ_WRITE_TOKEN` and `TAKARA_SESSION_SECRET` are both set.
   - The local and test driver is the JSON file.
   - The store interface is document-level: `get(key) -> {value, etag}`, `put(key, value, {ifMatch | create, ttlMs})`, `del(key, {ifMatch})`, `list(prefix)`.
   - There is no `incr`.
2. **Key layout.** The keys table above is replaced by these documents:

   | Document | Holds |
   |---|---|
   | `ws/biz/{id}.json` | `{business, members, subs, bills, invites, log}`, the whole business in one document, so every change is one atomic conditional write |
   | `ws/acct/{network}/{accountId}.json` | `[{bizId, role}]`, a lookup index only. Authorization always reads the business document, and `/me` drops stale entries. |
   | `ws/invite/{sha256(code)}.json` | `{bizId, expiresAt}`, a pointer. The invite itself lives in the business document's `invites`. |
   | `ws/nonce/{hex}.json` | `{network, expiresAt}` |

   - Invites and nonces carry an expiry, and expired ones read as missing.
   - They are also written with Blob `ttlDays` (1 day after expiry), so Blob deletes them on its own. Each such write costs one extra Blob Advanced Operation.
   - Business ids look like `b_` plus 12 characters.
3. **Encryption at rest.** Every Blob document is AES-256-GCM encrypted.
   - The key is HKDF-SHA256(`TAKARA_SESSION_SECRET`, info `takara-ws-v1`).
   - The document path is the additional authenticated data, so a ciphertext can't be moved to another key.
   - **Rotating `TAKARA_SESSION_SECRET` makes every stored document unreadable.** Routes return 500 `store_unreadable`, never "missing", and existing sessions end.
4. **Concurrency.** Each write is a conditional put on the document's ETag (`ifMatch`), or create-only for new documents.
   - A lost race re-reads and retries up to 6 times, then returns 409 `busy`.
   - A single-use nonce is read, then deleted with its ETag, so a replayed verify loses the delete.
   - Blob returns a weak ETag (`W/"..."`) on compressed reads, and the driver strips the `W/` before `ifMatch`.
5. **Rate limits.** Both are kept in memory per serverless instance, not in the store. Going over either returns **429** `rate_limited`.
   - 60 writes per account per minute.
   - `POST /api/auth/challenge` allows 20 per client IP per minute. The IP is the first `x-forwarded-for` hop, else the socket peer.
6. **Status codes beyond the list above:**

   | Status | Code | When |
   |---|---|---|
   | 201 | | `POST /biz`, `/invites`, `/invites/:code/accept`, `/subs`, `/bills` |
   | 405 | `method_not_allowed` | Known path, wrong method |
   | 429 | `rate_limited` | Over the write limit or the challenge limit |
   | 502 | `chain_unreachable` | RPC down during sign-in |
   | 500 | `not_configured` | Production without `TAKARA_SESSION_SECRET` or `BLOB_READ_WRITE_TOKEN` |
   | 500 | `store_unreadable` | A document can't be decrypted |

   Every error body is `{error, message}`.
7. **Payout address rules:**
   - Only an owner may change an owner's payout address. An admin or signer gets 403.
   - An owner changing someone else's address applies it at once: the owner is the top authority.
   - An admin or signer changing someone else's address creates `payoutPending` with `requestedBy` set to them. The member's current address stays in use.
   - A self-change goes to `pending` for every role, owners included. One exception: an owner who is the only owner, admin or signer applies their own change directly, because nobody else could approve it.
   - Approve or reject must come from an owner, admin or signer who is neither `requestedBy` nor the member. If nobody like that exists (for example the only other approver left), an owner decides.
   - The member sees a `payout_pending` alert naming who asked, so a change made on their behalf is never silent.
   - On `accept`, a `payoutAddress` equal to the joiner's own signed-in account applies at once. Any other address goes to `payoutPending` for approval.
8. **Subscriptions.**
   - `nextDueDate` defaults to `startDate` and advances only through `/paid`, keeping the anchor day.
   - `cadence` defaults to `monthly` and `startDate` defaults to today in the business time zone.
   - `PATCH` takes the create fields. `endDate: null` clears it. `status` is not patchable; use `/cancel`.
   - `/paid` on a cancelled sub, or one whose `nextDueDate` is already past `endDate`, returns 409.
9. **Bills.** `PATCH` also accepts `status: "open"|"cancelled"`, since otherwise nothing could reach the `cancelled` status. `paid` is reached only through `/paid`.
10. **Member pay.**
    - In responses, a stored `pay.nextDate` in the past is rolled forward to the next pay day, because no route marks payroll paid.
    - Invites with `payAmount` default `payCadence` to `monthly` and `payNextDate` to the accept date.
11. **Shapes the contract left open:**
    - `GET /biz/:id` returns `counts = {members, subs (active), bills (open), invites (open; null for signers), alerts}`.
    - For an employee, `counts` is `null` and `business` is limited to `{id, name, network, currency, timezone}`.
    - `GET /alerts` returns `[{kind, type, id, name, date, amount, message}]`.
      - `kind` is one of `overdue | due | ending | payout_pending | invite_open | pay_upcoming`.
      - `type` is one of `sub | bill | member | invite`. `id` is the record id, the member `accountId` or the invite code.
      - `date` and `amount` may be `null`.
      - Overdue alerts come first.
      - Employees get only `payout_pending` and `pay_upcoming` (within 7 days) for themselves. Bills alert 7 days ahead.
    - `GET /schedule` items also carry `overdue: true|false`.
      - An overdue subscription appears once, at its `nextDueDate`, with `overdue: true`. Its later cycles show again once it is marked paid up to date.
      - Overdue open bills are included and flagged too.
    - `POST /ask` returns `{answer, items?}`, where `items` has the schedule item shape.
      - "What's due …" answers lead with the overdue items, for example "1 overdue: E2E Monthly 12.50 USDC, due since 2026-03-31.", then list what falls in the window.
      - Owners, admins and signers can ask about overdue items, due dates for a named vendor or person, what's due today, tomorrow, this or next week, this or next month or the next N days, subscription cost per month or year, payroll, pending payout changes and open bills.
      - Employees get answers about their own pay and payout only.
    - `GET /invites` returns the open invite records plus `code` and `url`.
    - `DELETE` routes return `{ok: true}`.
    - `GET /activity` returns the log, newest first.
    - `GET /export.csv` sends `text/csv` with `content-disposition: attachment`.
      - The columns are the record fields.
      - Members add `payoutAddress, payoutPending, payAmount, payCadence, payNextDate`.
      - Cells starting with `= + - @` are prefixed with `'` so spreadsheets don't run them as formulas.
12. **Import.**
    - Column names are matched loosely, ignoring case, spaces and punctuation: `Start Date` is `startDate`, and `Account ID` is `accountId`.
    - Columns from an export that don't apply are ignored: `id`, `status`, `joinedAt` and the like.
    - Sub rows with a status other than `active`, and duplicates (same vendor, amount and cadence as an active sub), are skipped.
    - **Member rows become invites**, the same record as `POST /invites` (`name, email, role, payAmount, payCadence, payNextDate`, 7-day expiry). This was decided on 2026-11-28.
      - Nobody joins the business or enters an account index until they accept their invite themselves.
      - The response is `{added: [{name, role, code, url}], skipped: [{row, reason}]}`. A subscription import still returns `{added: <count>, skipped}`.
      - `accountId` and `payoutAddress` columns are accepted, so an exported CSV imports cleanly, but not used. The person picks their account by accepting, and their payout address when they join.
      - A row is skipped when its `accountId` is already a member, when an open invite has the same name and email (case-insensitive), or once the 100 open invites are used up.
      - The default role is `employee`. An owner row from a non-owner is skipped with "Only an owner can invite an owner.", and the rest of the import goes ahead.
    - At most 500 rows per import.
13. **Limits:**

    | Item | Limit |
    |---|---|
    | Businesses per account | 50 |
    | Members per business | 500 |
    | Subscriptions | 1000 |
    | Bills | 2000 |
    | Open invites | 100 |
    | Activity log | 500 entries |
    | `ask` question | 500 characters |
    | `schedule` `days` | 0–366 |
14. **Sign-in.**
    - `signature` may be base64 (NEP-413) or base58, with or without an `ed25519:` prefix.
    - A never-funded implicit account can sign in when its 64-hex id equals the signing public key and the account doesn't exist on chain yet. Such an account has no access keys to check, and its id is its key.
    - Once the account exists, only its real FullAccess keys count.
    - A nonce made for one network can't verify on another.
    - The challenge's `recipient` can be overridden with `TAKARA_AUTH_RECIPIENT`. The default is `takara-ai.vercel.app`.

### Deploy needs

- **Environment variables:**
  - `BLOB_READ_WRITE_TOKEN`, set by the Blob store connection.
  - `TAKARA_SESSION_SECRET`, 32 or more random characters, in every environment that should serve workspaces. Production has it.
  - Preview deployments without the secret return 500 `not_configured`, by design.
- **Optional variables:**
  - `TAKARA_APP_URL`, the invite link base.
  - `TAKARA_WS_PREFIX`, a Blob namespace. It defaults to empty on the production deployment, `preview/` on preview deployments, and `dev/` elsewhere.
  - `TAKARA_AUTH_RECIPIENT`.
- **How "deployed" is detected:** `VERCEL_ENV` is production or preview, or `VERCEL=1`, or `VERCEL_REGION` is set to a real region. `vercel dev` sets `VERCEL_REGION=dev1` and counts as local.
  - **Check after the first deploy:** the first sign-in's nonce document must appear under `ws/nonce/`, not `dev/ws/nonce/`.
- `platform/package.json` now depends on `@vercel/blob@2.9.0` (lockfile in `platform/package-lock.json`). Vercel installs it on build.
- `platform/vercel.json` rewrites `/api/v1/(.*)` to `/api/v1?path=$1`. The router accepts either the original path or `?path=`.

### Open decisions and known gaps

- **Resolved 2026-11-28:** member import creates invites (Deviations 12), and `/api/auth/challenge` is limited to 20 per IP per minute (Deviations 5).
- **The challenge limit is per instance.** Traffic spread over many serverless instances, or over many IPs, can exceed it. Each challenge still writes one small Blob document, which Blob deletes about a day after it expires.
- **Dependency audit.** `npm audit` reports a high-severity zod advisory (GHSA-mrhx-c7xc-m3w5) through `@vercel/oidc`, a dependency of `@vercel/blob@2.9.0`. Our code doesn't use that OIDC path; the store authenticates with `BLOB_READ_WRITE_TOKEN`.
