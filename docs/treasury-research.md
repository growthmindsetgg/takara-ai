# Treasury portfolio: research and page spec

Research notes, 2026-11-28. No code was changed. "Search summary" marks a figure taken from a search-result summary that was not read on the page itself. Yield rates are left out because they are vendor claims and go stale quickly.

## 1. Key findings

**How companies bucket cash**
- Corporate treasuries split cash by when it will be needed. Operating cash needs same-day access. Reserve cash has a horizon of roughly 6 to 12 months. Strategic cash covers 1 to 3 years and has no identified near-term use. Sizing starts from a cash forecast, and the segments are "reviewed and rebalanced" on a set schedule. [J.P. Morgan AM](https://am.jpmorgan.com/us/en/asset-management/liq/insights/liquidity-insights/leveraging-the-power-of-cash-segmentation/)
- Mercury's startup treasury tiers:
  - Operating: 4 to 6 weeks of expenses, or 8 to 10 weeks if cash flow is lumpy.
  - Reserve: 10 to 30% of cash.
  - The rest goes into a T-bill ladder.
  - Positions are reviewed monthly and after big cash events.
  [Mercury](https://mercury.com/blog/treasury-management-vc-backed-startups)
- Mercury's cash management guide suggests 2 to 3 months of expenses in checking. Its example uses separate accounts: operating, reserve (1 month), tax (15% of revenue) and payroll/overhead. [Mercury](https://mercury.com/blog/cash-management-methods)
- The usual small-business advice is to keep 3 to 6 months of operating expenses in a reserve, separate from the operating account. This is guidance, not a requirement (search summary). [QuickBooks](https://quickbooks.intuit.com/r/cash-flow/business-cash-reserve-emergency-fund/), [Capital One](https://www.capitalone.com/learn-grow/business-resources/how-much-cash-reserves-should-a-business-have/), [SCORE](https://www.score.org/blog/how-much-cash-should-small-business-keep-reserve)
- Money held for taxes already has a purpose, so it should not count as available cash. Splitting the balance into tax and payroll accounts shows the real picture (search summary across SMB reserve guides; no single source named). [QuickBooks](https://quickbooks.intuit.com/r/cash-flow/cash-reserve/)
- Profit First splits each deposit by percentage. A common starting split below $250K of real revenue is 5% profit, 50% owner's pay, 15% tax and 30% operating expenses (search summary across Profit First guides). [Relay](https://relayfi.com/blog/profit-first-percentages), [NorthOne](https://www.northone.com/blog/financial-management/profit-first-percentages)
- Withheld payroll taxes are "trust fund" taxes, held for the government until paid. [IRS](https://www.irs.gov/node/1458) Leaving them unpaid can make responsible people personally liable for 100% of the amount. [Patriot Software](https://www.patriotsoftware.com/blog/payroll/trust-fund-recovery-penalty-personal-liability-late-payroll-taxes/)
- In practice, reserves are thin. The median US small business held 27 "cash buffer days" in 2016 (about 600k firms), and a later 25-metro snapshot puts the median at 17.6 days (search summary). [JPMC Institute](https://www.jpmorganchase.com/institute/all-topics/business-growth-and-entrepreneurship/report-cash-flows-balances-and-buffer-days), [metro snapshot](https://www.jpmorganchase.com/institute/all-topics/business-growth-and-entrepreneurship/small-business-cash-liquidity-in-25-metro-areas) Days are a natural unit for owners, and they match Takara's runway.
- Crypto treasuries report runway as stablecoins divided by monthly USD spend. ENS targeted 12 months of runway held in its wallet (search summary). [ENS EP 6.1](https://docs.ens.domains/dao/proposals/6.1) Gitcoin publishes runway in its monthly reports (search summary). [Gitcoin](https://gov.gitcoin.co/t/dao-financial-report-may-2024/18987) GSR advises keeping operating reserves in stable assets, separate from long-term holdings (search summary). [CryptoBriefing](https://cryptobriefing.com/daos-native-token-treasury-concentration-risk/)

**Liquidity tiers and moving funds**
- Mercury Treasury:
  - Measures the portfolio "in months of cash".
  - Reserves and maturing bonds top up near-term cash automatically.
  - Withdrawals come from the most liquid holdings first.
  - It shows a warning before a withdrawal that sells a Treasury early.
  [Mercury Treasury](https://www.mercury.com/treasury)
- Bank-style auto rules keep an account between a minimum and a maximum balance, moving the difference to or from a supporting account (search summary). [Mercury help](https://support.mercury.com/hc/en-us/articles/28768212621332-Setting-up-auto-transfer-rules), [Rho help](https://www.rho.co/help-center/treasury)
- **Encumbrance accounting is the closest model to Takara's "set aside":**
  - Funds available = budget − actuals − encumbrances (search summary). [Oracle](https://docs.oracle.com/en/applications/peoplesoft/financials-and-supply-chain-management/9.2.056/peoplesoft-commitment-control/commitment-accounting.html)
  - An encumbrance represents a commitment, not an expenditure (search summary). [WA OFM](https://ofm.wa.gov/sites/default/files/legacy/policysc/85.30sc112.pdf)
  - Cancelling it returns the money to available (search summary).
  - Takara's buckets work the same way: they are earmarks inside one balance. Allocating means accepting a bill, and releasing means closing it. No transfer is needed.

**Metrics an owner looks at**
- Runway is the cash balance divided by monthly burn. Days cash on hand is cash divided by average daily operating expenses, with a suggested range of 30 to 90 days for small businesses. Its stated limitation is that it "doesn't account for upcoming liabilities". [Ramp](https://ramp.com/blog/business-banking/days-cash-on-hand) Takara's "free to spend" covers exactly that gap.
- Brex's dashboard shows a real-time cash balance, a runway forecast and monthly burn (search summary of a vendor page). [Brex](https://brex.com/solutions/startups/details) Arc offered "Arc Runway" for net-burn analysis (search summary, 2022 source). [BusinessWire](https://www.businesswire.com/news/home/20220816005532/en)
- Concentration risk matters. DAOs hold about 70% of their treasuries in their own token (search summary, GSR via [CryptoBriefing](https://cryptobriefing.com/daos-native-token-treasury-concentration-risk/)). Takara holds one asset (USDC) in one contract, and it should say so plainly.

**Controls**
- Segregation of duties separates authorization, custody, record-keeping and reconciliation. In a tiny business, the owner keeps the approval role, and someone other than the preparer signs off reconciliations (search summary). [JD Supra](https://production.jdsupra.com/legalnews/five-fraud-prevention-tactics-for-small-2997757), [Tipalti](https://tipalti.com/resources/learn/cash-controls/)
- Squads lets members spend below full approval through spending limits. Each limit sets an account, a token, a maximum amount, a period and allowed destinations. Approvals form an onchain history. [Squads limits](https://docs.squads.so/main/navigating-your-squad/settings/spending-limits), [Squads overview](https://docs.squads.so/main/getting-started/treasury-management-overview) Safe lists approval thresholds and spending limits for teams. [Safe](https://www.safe.global/teams)
- Request Finance routes invoices for approval, then batch pays them. Safe approval and payment happen in separate steps (search summary). [Request](https://www.request.finance/post/finance-controls)

**Products: what was actually found**
- Mercury: tiers measured in months of cash, automatic top-up, liquid-first withdrawals, and an early-sale warning. [Mercury Treasury](https://www.mercury.com/treasury)
- Brex: balance, runway and burn on one dashboard. [Brex](https://brex.com/solutions/startups/details)
- Ramp: a business account plus a money-market investment account. No runway view is documented. [Ramp](https://ramp.com/blog/introducing-ramp-treasury)
- Rho and Meow: T-bills and threshold sweeps (vendor pages only). [Rho](https://www.rho.co/product/treasury), [Meow](https://www.meow.com/perspectives/blog/automated-platforms-sweep-idle-cash-yield-liquidity)
- Treasure: yield on idle cash. Little detail was found. [Treasure](https://treasurefi.com/)
- Squads: sub-account vaults (for example payroll and marketing), spending limits and batch approvals. [Squads overview](https://docs.squads.so/main/getting-started/treasury-management-overview)
- Coinshift: consolidated balances across Safes. It is shifting toward credit. [Medium](https://medium.com/coinshift-treasury/coinshifts-15m-series-a-sneak-peek-into-v2-and-what-s-next-e40cac81927d), [RootData](https://www.rootdata.com/projects/detail/Coinshift?k=MzE1OA%3D%3D)
- Den: a Safe-based policy engine. Little primary detail was found. [RootData](https://www.rootdata.com/projects/detail/Den?k=NjY5Mw%3D%3D)
- Llama: role-based onchain permissions. [GitHub](https://github.com/llamaxyz/llama)
- Gap: no primary documentation or screenshot of any product's overview layout could be retrieved (the Mercury and Request help pages returned 403). The layout below is a synthesis, not a copy.

## 2. Treasury portfolio page spec for Takara

**Goal.** One screen that answers four questions: how much we hold, how much is promised, how much we can spend, and how long it lasts.

**Numbers and where they come from.** Every number on the page comes from one of these. A box with no source stays empty; it never shows a placeholder value.

| Label | Source | Status |
|---|---|---|
| Balance | `get_config().balance`, a public view. It drops on NEAR-native payouts and on `recover`. | Real today |
| Paid, not yet moved out | Engine `report` → `figures.settled_outflow`, sealed on chain. These are ledger-only payouts that still sit inside Balance. Hide the line when it is 0. | Real today |
| Set aside | `report` → `figures.reserved`, the sum of accepted commitments. Per-bill amounts come from `report.commitments` and are sealed on chain. `report` runs `ownerReport` in `platform/lib/networks.mjs` and needs the owner's ledger key. | Real today |
| Free to spend | `report` → `figures.spendable` = Balance − Paid − Set aside. A negative value shows as "Short by X". | Real today |
| Daily cost | `report` → `figures.daily_recurring_burn`: accepted monthly and weekly bills only, as a monthly equivalent ÷ 30. | Real today |
| Runway (days) | `report` → `figures.runway_days` = (Balance − Paid) ÷ Daily cost. It is null when no recurring bill is accepted. | Real today |
| Waiting (not set aside) | `report.commitments` with `state == claimed`, plus a "Waits on" field (signer, cooling-off or payout change), as on the Bills page. | Real today |
| Coming up (planned) | Workspace `GET /api/v1/biz/:id/schedule?days=60` (subscriptions, bills, pay, with `overdue`). Kept off chain, not set aside. | Real today |
| Rules | `get_config`: owners, signers, threshold, agent, paused, `max_payout`. Policy: `max_auto_pay`, `cooling_off_hours`, `min_runway_days`. | Real today |

**Layout, top to bottom**
1. **Four headline figures:** Balance, Set aside, Free to spend, Runway. When there is no runway, show "Runway appears once a recurring bill is set aside" instead of a number.
2. **Allocation bar.** One bar equals Balance, split into Paid not yet moved out, Set aside for team, Set aside for bills, and Free to spend.
   - "Team" means a `vendor_id` that starts with `member:`. That covers payroll and reimbursements; `chat.mjs` calls these reimbursements.
   - Inside each set-aside segment, sort by priority: critical, high, normal, discretionary.
   - Clicking a segment filters the list below.
   - If Free to spend is negative, draw no free segment. Show "Short by X" in the warning colour next to the bar.
3. **Set aside list.** One row per accepted bill: name, amount, due day, repeats, priority, and who accepted it (signer or AI agent). Row actions are described under Actions.
4. **Waiting (not set aside).** Claimed bills with their amounts and the "Waits on" field. Each row shows "If accepted, free to spend becomes X".
5. **Coming up, next 30 days.** The workspace schedule, overdue items first, with a total labelled "Planned, not set aside". Workspace bills carry only `paidTx` and no commitment ID, so show this list separately. Never add its total into Set aside.
6. **Safety cushion.** A single line: "Cushion: N days × daily cost = Y. The AI agent won't set aside an optional (discretionary) bill on its own if free to spend would fall below Y. A signer still can."
   - It is not a locked bucket.
   - High, normal and critical bills skip the check.
   - A signer's direct acceptance and Recover skip it too.
7. **Holdings.** "100% USDC (`asset`) in 1 treasury contract (`account`)", with an explorer link. This is the honest concentration figure.
8. **Controls strip:** owners, signers and threshold, AI agent (active or revoked), paused, max per payment, auto-pay limit, and cooling-off hours.
9. **No treasury linked** (linking is optional in v1). Show only "Coming up" and a "Link a treasury" call to action. Show no balance figures.
10. **Viewer without the owner's ledger key.** Show Balance, Holdings and Controls from `get_config`. In place of the other figures, show "Set aside and free to spend are sealed. Only the owner can open them."

**Actions.** All are real today unless marked otherwise. Every confirm dialog shows Free to spend before and after.
- **Add funds.** `ft_transfer_call` into the treasury (`ft_on_transfer`). Anyone may fund it.
- **Release (owner).** `close_commitment` on an accepted bill. It is permanent: the bill closes and Takara will not pay it. Dialog: "Free to spend goes from X to Y. This can't be undone."
- **Send back to waiting (signer, discretionary only).** `downgrade_discretionary` moves the bill from accepted back to claimed. It needs a signer's acceptance again, so label it differently from Release.
- **Recover funds (owner).** `recover(amount, to)` with a 1 yoctoNEAR deposit. It works while paused or with the agent revoked. It is capped by Balance, not by Free to spend. If the amount is greater than Free to spend, warn: "This uses money set aside for bills. Those bills may not get paid."
- **Pause / Resume** and **Revoke AI agent**: owner only.
- **No "move between buckets".** Buckets are earmarks inside one contract, so allocating is accepting a bill and un-allocating is Release.
- **Activity feed** (funded, accepted, closed, downgraded, settled, recovered, paused): needs building. Events are emitted on chain, but `platform/` reads them only from the logs of its own calls. No history indexer was found in `platform/` or `backend/`.

**Needs building. Show nothing until it exists; no sample numbers.**
- **Earning interest (yield).** There is no yield integration.
- **Multi-asset holdings.** The contract holds one `asset`.
- **Tax savings.** There is no on-chain earmark that an owner can create. Only the agent registers claims, from documents.
- **Emergency fund goal.** An owner-set target, for example "3 months", stored in the workspace and compared with real runway. The target is the owner's choice, not a computed value.
- **Spending trend.** Burn from actual payouts needs the event indexer. Today's daily cost comes from scheduled bills only.

## 3. Buckets and labels for a small-business owner

| Label on screen | Meaning | Status |
|---|---|---|
| Free to spend | Money not promised to anything | Real |
| Set aside for team | Accepted payroll and reimbursements for team members | Real |
| Set aside for bills | Accepted vendor bills and subscriptions | Real |
| Waiting | Bills received but not yet accepted; no money held; shows who it waits on | Real |
| Paid, not yet moved out | Paid on the ledger; still inside the balance | Real (shown when > 0) |
| Safety cushion (N days) | Floor the AI agent won't cross for optional bills | Real rule, not a bucket |
| Coming up | Due in the next 30 days, from your workspace | Real, off chain |
| Tax savings / Emergency fund / Earning interest | Future buckets | Needs building |

Optional guidance text the owner can act on: "Many small businesses aim to keep 3 to 6 months of costs in reserve. You can set your own cushion in your rules." Show it as advice, never as a figure Takara computed.

**Notes for the team, from reading the code**
- The `queries` text in `engine/src/engine.rs` (around line 599) says daily burn counts "claimed, accepted" bills, but `daily_burn()` (around lines 222–235) counts accepted bills only. `platform/lib/networks.mjs` line 137 already overrides the label, but the engine text itself is still stale.
- Runway uses Balance − Paid and does not subtract Set aside. A large one-off bill that is set aside does not shorten runway, so runway can look longer than free cash supports. A "Runway on free to spend" figure would be a new derived number, so it needs building.
- Wording: the Bills page filter says "Reserved", while How it works and this spec say "Set aside". Pick one.
