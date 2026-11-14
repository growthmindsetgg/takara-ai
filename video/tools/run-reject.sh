#!/usr/bin/env bash
# One-time on-chain Reject of the Bigagency bill (commitment 8) as the Signer, for the demo video.
# Approved by the founder on 2026-11-14. Waits for the recorder's ready flag, re-checks that the
# bill is still open, runs the exact command the app shows (key stays in the NEAR CLI keychain),
# and hands the transaction hash back to the recorder. Never prints or reads any key.
set -u
cd "$(dirname "$0")/../.."
FLAG=video/raw/w01_ready.flag
OUT=video/raw/w01_hash.txt
LOG=video/terminal/reject.txt
until [ -f "$FLAG" ]; do sleep 1; done

state=$(node --input-type=module -e '
const r=await fetch("https://rpc.mainnet.fastnear.com",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"query",params:{request_type:"call_function",finality:"final",account_id:"treasury.takara-ai-hq.near",method_name:"get_commitment",args_base64:Buffer.from(JSON.stringify({commitment_id:"8"})).toString("base64")}})});
const j=await r.json();process.stdout.write(JSON.parse(Buffer.from(j.result.result).toString()).state)')
if [ "$state" != "claimed" ]; then echo "ERROR commitment 8 is $state, not claimed" > "$OUT"; exit 1; fi

near contract call-function as-transaction 'treasury.takara-ai-hq.near' 'close_commitment' \
  json-args '{"commitment_id":"8"}' prepaid-gas '30 Tgas' attached-deposit '0 NEAR' \
  sign-as 'signer.takara-ai-hq.near' network-config mainnet sign-with-legacy-keychain send > "$LOG" 2>&1
code=$?
hash=$(grep -oE 'Transaction ID: [1-9A-HJ-NP-Za-km-z]{43,44}' "$LOG" | head -1 | awk '{print $3}')
if [ $code -ne 0 ] || [ -z "$hash" ]; then echo "ERROR near exited $code; see $LOG" > "$OUT"; exit 1; fi
echo "$hash" > "$OUT"
echo "rejected: $hash"
