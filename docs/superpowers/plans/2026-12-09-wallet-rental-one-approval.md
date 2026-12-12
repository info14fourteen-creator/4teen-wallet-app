# Wallet rental with one approval — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Start resource delivery after the first verified TRON block, continue the same wallet operation without another approval or rental payment, and publish its actual outcome promptly.

**Architecture:** TronixRent tracks resource delivery and payment finality separately. The wallet retains local signing authority, uses one approved intent in the running operation, checks fresh on-chain resource quotas, and never treats rental delivery as operation success. Receipt observation is separate from signing and recovery.

**Tech stack:** TronixRent TypeScript/Postgres, TRON RPC, wallet React Native/Expo and TypeScript. **Spec:** chat decision of 2026-12-09: first verified block, one user approval, short visible wait, in-app result.

## Global constraints

- Wallet-only managed path. No change to public rental checkout. No server-held wallet key or new OS push notifications.
- No spend from a quote, submitted hash by itself, noncanonical block, wrong payer/receiver/amount, expired payment, or a reused payment hash. Keep the existing advance limits and reconciliation.
- One original order and one rental payment. Durable per-leg state before provider submission. Never replace an ambiguous purchase or a delivered leg. No new fee outside the user's authorization.
- Success or failure notifications describe the final action. Only a matching chain receipt can confirm a sent action. A pre-broadcast stop is explicitly “not sent”, never a chain failure. No promise of signing while the app is killed or locked.

## Review focus

- A proof matches the hash but not the sender, recipient, amount, or first block: no advance.
- One leg is slow or its state is ambiguous: independent work can proceed only on already-reserved capacity; no duplicate purchases on restart.
- One leg expires or is below the verified need: do not execute on stale resources.
- Payment loses first-block inclusion: settlement reconciles the original order; no new rental or silent burn.
- A slow receipt or earlier rental blocks neither another final result nor the screen. Pending/duplicate/intermediate states do not generate a final banner.

### Task 1: Advance and fulfill independent legs

**Files (TronixRent):** `src/index.ts`, `src/broker/managed-wallet-rental.ts`, existing fulfillment/repository files that persist the managed lease; `tests/managed-wallet-rental.test.ts` and `tests/wallet-advance-finality.test.ts`.

- [ ] Add a controlled test with Energy awaiting acknowledgement and Bandwidth already independently funded: both purchase attempts begin, each is called once, restart does not repeat the pending purchase. Assert first-block mismatch does not reserve or buy.
- [ ] Run targeted tests on the deployed revision and verify the independent-leg case fails because of sequential execution.
- [ ] Split the managed state update from provider IO: serialize durable per-leg claims and reserve against the whole order first, then start only independent, already-budgeted legs concurrently. Keep replacements serialized and only after an explicit no-charge refusal. Persist each receipt and expiry separately.
- [ ] Expose a distinct wallet execution-readiness status only after verified active advance or confirmed payment, matching order/payment proof and complete, unexpired resource coverage. Leave payment finality pending when it is pending.
- [ ] Run targeted tests, full `pnpm test` and `pnpm build`. No live provider purchase.

### Task 2: Continue the original operation in the wallet

**Files (wallet):** `apps/mobile/src/services/energy-resale.ts`, `apps/mobile/src/services/wallet/contract-operation.ts`, `apps/mobile/src/services/energy-resale.test.mjs`.

- [ ] Add failing tests: advance-backed delivery resumes the original authorized intent with exactly one payment; missing readiness, expired/partial delivery, changed fee, and settlement absence do not submit or repurchase. Preserve legacy `confirmed + completed` behavior.
- [ ] Make payment-proof submission nonblocking to the status reader after the wallet broadcasts the original payment. Use only the matching, server-verified readiness result; make no inference from a local hash or generic `submitted` state. Re-simulate action and check fresh Energy, funded Bandwidth and fee/amount bounds before signing. Keep required Swap approval and Swap under the same user authorization.
- [ ] Verify simulated sends, token approval + Swap, Buy, ambassador registration/withdrawal and liquidity; confirm no additional signature prompt in the normal path. When app is locked or killed, reconcile without automatic signing; leave actionable status for recovery.

### Task 3: Prompt, accurate in-app results

**Files (wallet):** `apps/mobile/src/notice/use-operation-receipt-monitor.ts`, `apps/mobile/src/notice/use-operation-receipt-monitor.test.mjs`, shared approved-operation/notice helpers and existing i18n copy as needed.

- [ ] Add tests for slow receipt A and ready receipt B, immediate scheduling after a journaled broadcast, one notice per terminal TXID, and an unsubmitted operation stopped after paid rental. Test no success notice for rental alone or successful intermediate token approval.
- [ ] Keep the existing 3-second foreground handoff. Schedule a receipt check immediately after an acknowledged broadcast and on foreground return. Use bounded timeout/concurrency for pending receipts and bounded retries so a hung RPC never blocks other results. Feed matching terminal results into the existing deduplicated queue. Preserve terminal truth and distinguish “not sent” from “failed on TRON”.
- [ ] Run full mobile tests and `pnpm exec tsc --noEmit -p apps/mobile/tsconfig.json`. Report measured delays in no-spend simulations separately from live payment and end-device timing.
