# Wallet Outgoing Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Deliver the final network result as a system notification when 4TEEN Wallet is closed.

**Architecture:** Reuse the opt-in wallet push subscription and persistent delivery queue. Before broadcast, submit only the hash of the final transaction, then independently verify the confirmed transaction's owner, method and receipt on the server. Preserve the stable receipt hash in the authenticated feed for deduplication.

**Tech stack:** Expo, Node.js, PostgreSQL, TRON solidity endpoints.

**Spec:** Extends [incoming push design](../specs/2026-12-09-incoming-wallet-push-design.md) to final outgoing results.

## Constraints and review focus

- No signed transactions, addresses, or amounts in a system push payload. The authenticated watch request identifies the wallet whose subscription it uses.
- Routing, approvals, and rent payments must not synthesize a final result. Reject a mismatching wallet, method, hash, approval, and non-final receipt.
- Registration failure must not prevent the reviewed wallet transaction from proceeding, nor change fees or submit a second transaction.
- Expire unresolved watches; bound request volume and reject stale receipts. Retry transport without emitting duplicate history rows.
- Do not use real payments in QA or publish to stores. Use a closed-app device test before claiming system delivery.

## Tasks

- [ ] Prove classification against TRON fixtures, including native Send, TRC20 Send, Swap, approval, rental payment, wrong owner, failed execution and non-final receipt.
- [ ] Add authenticated, bounded watch registration and a durable queue with Postgres tests; use only solidity reads before recording a result.
- [ ] Register final journals, carry the result through APNs/FCM transport and merge it by hash in the wallet center. Test rejection, idempotency and coexistence with incoming notifications.
- [ ] Verify CI, iOS and Android build/run, and use isolated subscriptions for closed-app delivery checks.
