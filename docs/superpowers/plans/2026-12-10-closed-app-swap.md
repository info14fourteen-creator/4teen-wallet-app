# Closed-app Swap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax.

**Goal:** One confirmed swap keeps running after termination, with the original payment and no automatic extra charge.

**Architecture:** Sign exact payment, optional Approve and swap on-device before handoff. An independent Wallet API worker, backed by Postgres and encrypted payloads, owns all dispatch once it accepts handoff.

**Tech Stack:** React Native/Expo, TronWeb, Node/Express, Postgres.

**Spec:** `docs/superpowers/specs/2026-12-10-closed-app-swap-design.md`.

## Global constraints

- No real payment, provider purchase or broadcast during verification.
- Seed and signing key never leave the wallet. Temporary signed bytes never appear in telemetry, responses, notification endpoints, or plaintext database columns.
- Keep the same order, exact signed bytes and confirmed limits. Only a matching successful receipt can complete the swap. Do not automatically fall back to a second execution path after an ambiguous handoff.
- Feature defaults off; require actual cross-platform no-spend evidence before distribution as working.

## Review focus

- Different signed bytes under the same intent or order.
- Lost acknowledgement and database/worker restart at broadcast.
- Cancellation racing first dispatch and late network inclusion.
- Provider says delivered but quotas are no longer available.
- First-use allowance, drift in sponsor or resources, signed TXID/JSON mismatch, and expiry.

### Task 1: Durable dispatch journal

- [ ] Add tests for retrying identical bytes after network ambiguity, not dispatching before original rental and stage readiness, and no extra payment after restart.
- [ ] Implement the idempotency and ownership state transitions, expiry, encrypted job persistence and authenticated status/cancel. Run simulated multi-worker tests.

### Task 2: Strict chain and broker adapters

- [ ] Verify serialized transaction bytes and signer, router/Approve target, chain deadlines and fee exposure. Test using isolated, locally signed vectors.
- [ ] Read the exact order and matching payment; re-simulate the signed contract call and check wallet quotas before each dispatch. Test early reclaim and RPC failure without spending.

### Task 3: Wallet integration and acceptance

- [ ] Prepare and sign drafts under the existing one-confirmation signing gate. Record deterministic intent before upload. Recover lost acknowledgement without legacy fallback, restore status and provide cancel.
- [ ] Exercise killed app and server restart without mainnet writes on both platforms. Verify builds and upload only the intended artifacts; update iPhone without submitting to either store.
