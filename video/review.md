# Review: takara-demo-v1.mp4

Method: a frame every 2 s, plus one every 1 s for 0 to 16 s; full-res frames at 0:22, 1:04, 1:22, 1:25 and 1:52; SRT read in full; speech onsets from silencedetect compared with cue starts; loudnorm and container checks.

## Rules

| Rule | Result | Evidence |
|---|---|---|
| Problem stated in one line first | PASS | 0:00-0:05 "An AI agent runs your money. What stops it taking control?" over an empty terminal |
| Test 8 refusal inside 15 s, before any UI | PASS | 0:08 `propose_policy` REFUSED `E_NOT_POLICY_SIGNER`; 0:10 `recover` REFUSED `E_NOT_OWNER`; first app UI at 0:15 |
| No intro or architecture slides | PASS | Terminal, then app, then product page |
| Mon (limits) | PARTIAL | 0:16-0:32 shows reserves and free to spend. The spec's Monday (edit limits, JSON diff, sign) is missing, a known conflict (checklist #7) |
| Tue: test 5 | PASS | 0:33-0:51 Vendors: Railway frozen, both destinations, "Decided by Signer (signer.takara-ai-hq.near)", cooling-off |
| Wed: claimed is not accepted | PASS (inverted) | 0:52-1:12 Bigagency 0.90 not reserved, "0.825 USDC short", Reject, then `close_commitment … 30 Tgas, no deposit`. Ends on a "Confirm in your wallet" spinner, so the result is never shown |
| Thu: refusal names payroll and Railway | PASS | 1:14-1:24 "Blocked: paying Ana 0.40 USDC would break money reserved for Payroll run and Railway" |
| Ask Banto query exact | PASS | 1:26 typed "Why was the 0.40 payment blocked?". The "Still open" sentence is not read |
| Fri: paid, labelled honestly | PASS | 1:32-1:41 Ana view "Paid … 0.40 USDC", narration "a real transfer on NEAR" |
| Close: report with its queries | PASS | 1:42-1:48 0.88 − 0.805 = 0.075, runway 34 days, each figure with its query |
| Ends on headline or product | PASS* | 1:48-1:56 product hero (*see fix 1) |
| Figures 0.88/0.805/0.075/34/Caught 5/0.90/0.825/Ana 0.40 | PASS | Home at 0:16, Approvals at 0:52, Reports at 1:14, report at 1:42. 0.88 is on screen only at 1:42 |
| No "no tokens move", no "confidential settlement" | PASS | SRT is clean; 1:42 reads "leaves the treasury as a token transfer" |
| Testnet panels not shown as mainnet | FAIL | 1:48-1:56 Judge check 1, "Balance 1,000 USDC / Payroll 600 / 400 / 120 short", unlabelled, straight after the mainnet run; 1:25 Ask Banto chip reads "Why was the 400 payment blocked?" |
| Story continuity | FAIL | Bigagency is rejected at 1:12, yet 1:13, 1:24, 1:31 and 1:42 still show "1 bill is waiting for a Signer's approval" with an Approvals badge of 1; greeting changes from "Good evening" to "Good morning" |
| "Approve anyway" never clicked | PASS | 1:01-1:07 the cursor goes to Reject |
| Privacy: names, keys, .secrets | PASS | Only fictional Ana and `*.takara-ai-hq.near` accounts; no keys, no file tree |
| Captions readable on a phone | PARTIAL | Size is fine (about 50 px at 1080p), but white text on a translucent grey box over the light UI is low contrast (0:22, 1:25, 1:52) |
| Captions in sync with speech | PASS | Speech onsets within about 60 ms of cue starts (0.45/0.40, 12.74/12.68, 52.92/52.87) |
| Audio | PASS | AAC 48 kHz, −16.0 LUFS integrated, −4.1 dBTP |
| Length, size, codec | PASS | 1:56 (X limit 2:20; spec target 90 s), 24.6 MB, H.264 High 1080p30 yuv420p, faststart |
| File name | FAIL | `takara-demo-v1.mp4`; the checklist wants `video/takara-demo-final.mp4` |

## Fixes, in priority order

1. **1:48-1:56:** cut the testnet Judge check panel (1,000/600/400). Crop to the hero headline, or end on the mainnet Home.
2. **1:13-1:47:** re-record Reports, Ask Banto, Friday Home and the report after the rejection, so the Bigagency banner and the Approvals badge of 1 are gone. Rejection reserves nothing, so the figures stay the same.
3. **1:25:** the "Why was the 400 payment blocked?" chip comes from testnet-scale copy. Fix the chip or crop it out.
4. **1:10-1:12:** end Wednesday on the result (v2 Approvals with no bill), not the spinner.
5. **All captions:** make the box about 85% opaque black, or add a text outline.
6. Optional: add a 3-4 s Monday Policy-sign shot; expand "How is this calculated?" on Monday so 0.88 is on screen when it is said.
7. Export as `video/takara-demo-final.mp4`.
