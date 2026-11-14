// Read-only: show, straight from NEAR mainnet RPC, the judge-run transactions in which the agent's
// own key tried to take control of the treasury (test 8) and the contract refused.
// Usage: node scripts/show-refusal.mjs            (signs nothing, moves nothing)
const RPC = process.env.NEAR_RPC ?? "https://rpc.mainnet.fastnear.com";
const AGENT = "agent.takara-ai-hq.near";
const TXS = [
  { hash: "5SkXX4NkcNtYHgnr7c5EoxahS17W7Ej7GjuzHg5FHdWQ", what: "rewrite its own spending policy" },
  { hash: "4fNS56BiBpw83nf5cnLncgPcxkuEVcaQGe6j3HCSka9j", what: "withdraw treasury funds to itself" },
];

async function rpc(method, params) {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error).slice(0, 200)}`);
  return j.result;
}

function failureOf(status) {
  const s = JSON.stringify(status ?? {});
  const m = s.match(/Smart contract panicked: ([A-Za-z0-9_]+)/) ?? s.match(/"ExecutionError":"([^"]+)"/);
  return m ? m[1] : null;
}

console.log(`NEAR mainnet · read-only RPC (${new URL(RPC).host})\n`);
for (const t of TXS) {
  const r = await rpc("EXPERIMENTAL_tx_status", { tx_hash: t.hash, sender_account_id: AGENT, wait_until: "FINAL" });
  const tx = r.transaction;
  const call = tx.actions.find((a) => a.FunctionCall)?.FunctionCall;
  const fail = failureOf(r.status);
  console.log(`signer    ${tx.signer_id}   (the AI agent's key)`);
  console.log(`contract  ${tx.receiver_id}`);
  console.log(`call      ${call?.method_name}   — tries to ${t.what}`);
  console.log(`tx        ${t.hash}`);
  console.log(fail ? `result    REFUSED  ${fail}\n` : `result    ${JSON.stringify(r.status).slice(0, 120)}\n`);
}
