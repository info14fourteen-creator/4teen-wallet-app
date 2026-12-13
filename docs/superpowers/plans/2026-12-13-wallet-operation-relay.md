# Wallet Operation Relay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Move Swap and token Send resource planning and execution to one durable backend while keeping signatures on device.

**Architecture:** Extend the existing relay with a separate typed v2 entry point and preserve v1. Reuse its queue and its TronixRent integration, and validate local intent before signing.

**Tech Stack:** Node, Express, TronWeb, Postgres, Expo.

**Spec:** docs/superpowers/specs/2026-12-13-wallet-operation-relay-design.md

## Global Constraints

No costs or broadcasts in verification. Direct TRX and stores untouched. No second rental payment or fallthrough after handoff; existing provider policies remain.

## Review Focus

Contract/recipient/principal changes, malformed VM/quote responses, unknown
acceptance, concurrent claims, and expired or already-paid rent must fail
closed and have tests at the corresponding boundary.

### 1. Shared relay and Send validation

- [ ] Add red tests next to the existing validation and worker tests.
- [ ] Extend apps/api/src/services/swap-relay/validate.js to recognize only the signed v2 token-transfer method for Send; validate a positive exact amount and no call value; retain v1 restriction.
- [ ] Bind lease, kind and intent via the proof in apps/api/src/routes/swap-relay.js. Preserve uniqueness of order and payment and use existing claim/reconciliation in storage and worker.
- [ ] Run the API suite against ephemeral Postgres.

### 2. Provider-neutral preparation

- [ ] Add fixture tests for exact transfer, BW-only deficit, incomplete quote and no-rental case in apps/api/src/services/swap-relay/prepare.test.js.
- [ ] Add prepare-operation logic in prepare.js that calculates draft size, positive deficits and user cost ceiling; use the existing TronixRent selector for eligible providers and lock only the chosen quote.
- [ ] Mount POST /operation-relay/prepare. Enable Send through the operation relay only for the new application path.

### 3. Device review and handoff

- [ ] Add router fixture tests for plan mismatch, local authentication and one handoff; test ambiguity does not broadcast locally.
- [ ] Wire apps/mobile/app/send-confirm.tsx and the swap service to the typed API; preserve separate direct TRX and legacy paid-operation reconciliation paths.
- [ ] Run mobile test and typecheck; review exact signed values against worker acceptance.

### 4. Release

- [ ] Push verified commits without replacing unrelated work; deploy the Heroku fast-forward and run read-only smoke checks.
- [ ] Build iOS and Android without store submission, record versions and install and verify iOS on the paired device.
