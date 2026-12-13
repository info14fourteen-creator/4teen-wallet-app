# Parallel Wallet Relay Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans to implement task-by-task.

**Goal:** Allow a wallet-funded Swap, token Send and contract Buy to progress independently without spending the same balance or quota twice.

**Architecture:** Persist a per-operation reservation with the signed relay job. Serialize only admission and dispatch on a given wallet, not receipt or delivery waits. Keep unique rental/order and transaction identities. Use the same remaining resources for Send/Buy quotes and dispatch. Do not change direct TRX.

**Tech stack:** PostgreSQL, Node.js wallet relay and Expo shared client.

## Review focus

Check an ambiguous payment, an older row without a reservation, the same order in two requests, two different purposes on one address, staked vs free Bandwidth, and on-chain vs in-app notification deduplication.

- [ ] Test and implement atomic admission and release in the relay store and migration. A repeated job or order must not create another charge.
- [ ] Test and implement deductions in resource planning and readiness. Settlement of one job must not unblock spending reserved by a different in-flight job.
- [ ] Test and implement purpose-scoped client guards and terminal notices. Test offline only; no store changes.
