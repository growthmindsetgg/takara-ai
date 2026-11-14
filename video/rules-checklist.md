# Demo video rules checklist

Tick every line before export. Sources: **C** = `Takara AI implementation contract.md`, **DS** = `docs/demo-script.md`, **RF** = `docs/recording-flow.html`, **FB** = founder brief (no file).

## 1. Structure and story

- [ ] The problem is said in one line first. (C:205, FB)
- [ ] Test 8 is on camera inside the first 15 s, before any UI tour: the agent key tries a policy rewrite and the contract returns a named rejection. (C:205, C:167, C:174, FB)
- [ ] The opening is the refusal itself, not an optional extra at the end. (C:216)
- [ ] Test 5 is in the video: Railway payout destination changed, payment suspended, both destinations shown, vendor record untouched, Signer approval then cooling-off. (C:164, C:174, C:210, DS:84, RF:118)
- [ ] The core refusal is shown: payment blocked because Payroll and Railway are reserved, and the reason names both. (C:212, DS:83, RF:112)
- [ ] Claimed is not accepted: a verified bill is accepted and reserved. (C:211)
- [ ] The close is a report: reserved, free to spend, runway in days, each with its query ("How is this calculated?"). (C:214, DS:82, RF:105)
- [ ] One continuous week in the life of one business (Mon limits, Tue Railway, Wed invoice, Thu refusal, Fri top-up and settle, then the report). (C:205-214, FB)
- [ ] No architecture slides and no intro. (C:205, FB)
- [ ] Length about 2 min or less, never over 3. Spec target is 90 s. (C:205, FB; DS:1 and RF:66 say 3 min, so cut to fit)
- [ ] Reject as Signer is shown once. (DS:86-87, RF:97, FB)
- [ ] "Approve anyway" is never clicked and never shown being clicked. (DS:106, RF:99, FB)
- [ ] Ask Banto query typed exactly: `Why was the 0.40 payment blocked?` (FB, DS:90). Not "Why was Ana's payment blocked?" (RF:247, wrong on mainnet).
- [ ] Do not read out Ask Banto's "Still open: 0.04 ... 0.90 ..." sentence in the "Was Ana reimbursed?" answer, unless `payeeName` is fixed first. (DS:89)
- [ ] Don't click the wallet chooser's gear icon. (DS:86, RF:101)
- [ ] Ends on the headline or the product, not a feature list. (DS:93, RF:162)

## 2. Truthfulness

- [ ] Say the mainnet scope once: policy enforcement and all ten security tests ran on NEAR testnet; the mainnet leg is a separate, labelled run. Never imply end-to-end enforcement beyond what was run. (C:154, C:199)
- [ ] The Amendment 2026-11-14 wins for NEAR-native payouts: `settle` now sends the tokens (`ft_transfer`). Settled payments are real USDC transfers on mainnet. (C:224-253, DS:113)
- [ ] Never say or caption "no tokens move". (DS:113, RF:103, FB)
- [ ] Do NOT use the spec's Friday wording "settles confidentially to the recipient's chain". Per the amendment each NEAR payout reveals amount and payee on chain; only reserves, policy, vendor registry and private records stay sealed. (C:213 vs C:255-260, DS:91)
- [ ] Say "real USDC, kept small on purpose" once, then talk in screen figures. (DS:39)
- [ ] Mainnet figures only as the chain shows them; read off the screen, nothing edited into frames. (DS:5, FB)
- [ ] Testnet panels ("Live from NEAR testnet", tUSDC) never presented as mainnet. (DS:79, FB)
- [ ] Confidentiality, not anonymity; no compliance-screening claim (none integrated). (C:191, C:195)
- [ ] Don't claim the app holds keys or moves money by itself; the agent settles only inside a TEE-issued authorization. (DS:112)
- [ ] Don't claim Preview items work: buying a plan, adding teammates, payroll setup, weekly payroll, alert delivery. "Add funds" only opens an explanation. (DS:114, DS:106)
- [ ] Nightly and Ledger wallets not shown or mentioned. (DS:115)
- [ ] Expected live mainnet figures to check every frame against (screen is source of truth, DS:24):
  - [ ] Balance 0.88 USDC (DS:25, RF:153)
  - [ ] Set aside 0.805: Payroll, Railway, Inkwell, Tiny Logo (DS:26, RF:103)
  - [ ] Free to spend 0.075 (DS:27)
  - [ ] Runway 34 days (DS:28)
  - [ ] Big Agency 0.90 waiting for a Signer; approving would leave 0.825 short (DS:29, RF:98)
  - [ ] Caught 5 (RF:103)
  - [ ] Settled: Ana 0.40, Railway/payroll 0.12 (DS:30)
  - Note: once the Signer rejects Big Agency, "Needs you" reads 0 and the card closes, so later frames differ from the first Home frame. (DS:87)

## 3. Privacy and safety

- [ ] Fictional business data only (Payroll run, Railway, Inkwell, Tiny Logo, Big Agency, Ana). (FB)
- [ ] No personal email, real name or personal wallet on screen; clean browser profile, no extensions overlaid. (FB, DS:62)
- [ ] `.secrets/` never on screen (terminal, editor, file tree, autocomplete). (FB)
- [ ] No private keys or seed phrases visible, including in the wallet popup or terminal history. (FB)
- [ ] Only `signer.takara-ai-hq.near` appears in the wallet step. (DS:17, RF:72)
- [ ] The video itself pays nothing; the seed's founder-run payment is not run on camera. (DS:49-50, DS:112)

## 4. Technical

- [ ] 1080p, H.264. (FB)
- [ ] Audio normalised to -16 LUFS. (FB)
- [ ] Burned-in captions plus a separate `.srt`. (FB)
- [ ] File under 512 MB. (FB)
- [ ] Plays on mobile: `yuv420p`, `+faststart`. (FB)
- [ ] Indian male voice-over, in sync with the screen. (FB)
- [ ] Recording window 1280 x 800 or larger, Viewing as Owner, Ask Banto closed, first-use hints dismissed by a dry run. (DS:62-67, RF:70-71)
- [ ] Final file saved as `video/takara-demo-final.mp4` (named in `video/x-post.md`). (FB)

## Source conflicts to resolve before recording

1. **Opening.** DS:78 and RF:115 open on the product page with the Judge check 1 strip (Ana refused). C:205 and FB require test 8 (agent key refused) first, within 15 s. Neither script has a test 8 shot, so one must be added.
2. **Length.** DS:1 and RF:66 are about 3 min (16 shots to 2:55). C:205 targets 90 s; FB says about 2 min, never over 3. Both scripts need trimming.
3. **Ask Banto query.** RF:247 types "Why was Ana's payment blocked?". DS:90 says that answers about Big Agency on mainnet. Use "Why was the 0.40 payment blocked?".
4. **Shot 2 voiceover.** DS:79 "These checks ran as real transactions on NEAR mainnet..." vs RF "These figures are read live from NEAR...". Use the DS wording.
5. **Shot 11 wording.** DS:88 shows "Held: ..."; RF says "refused with a reason". Use "held".
6. **Friday beat.** C:213 says "settles confidentially". The amendment (C:255) says amount and payee are public at payment time. Use DS:91 wording.
7. **Beat order.** C:207-214 week order (Mon policy edit and sign, Tue Railway, Wed, Thu, Fri) differs from the script order (Home, Caught, Railway, Approvals/Reject, Ana, Ask). The scripts have no Monday limits-and-sign shot.
8. **Attestation shot (shot 15).** DS:92 mainnet command is unrehearsed (testnet one is proven). Not a spec beat, so the first thing to drop for length.
9. **Test 8 network.** C:199 says all security tests run on testnet. If the opening shot is run against mainnet, caption it accordingly, or run it on testnet and label it so.
