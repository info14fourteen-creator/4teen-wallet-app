# QuotaGuard proxy usage — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Cut idle proxy tunnels without risking provider balance correctness, execution latency, or static-IP routing.

**Architecture:** Keep a bounded connection pool in the quote/provider transport. Coalesce background balance checks and fetch only what funding actually needs. Separate background checks from the fresh checks that authorize spending.

**Tech stack:** TronixRent TypeScript, Undici, Heroku, QuotaGuard. **Spec:** chat request of 2026-12-09 to investigate the high monthly usage with one active wallet.

## Global constraints

- Do not change the plan again, provider credentials, static-IP policy, charge policy, or public API. Never log proxy URLs, headers, wallet data or request payloads.
- No cached order mutation or stale/incomplete balance as authority to purchase or replenish. Preserve pending reconciliation and last-moment fresh funding guards. No live test spend.

## Review focus

- HTTPS tunnel reuse across repeated reads, idle reconnect, credential isolation, concurrent callers, and no change in proxy fallback policy.
- Scheduled funding with no actionable deficit; reserve actually low; balance read unavailable; duplicate in-flight health check.
- Measure separate connection/request rates per provider and workload, avoiding URLs with query data. An admin dashboard read must not masquerade as a payment.

### Task 1: Pool proxy connections

**Files:** TronixRent `src/providers/http.ts`, `src/broker/provider-funding.ts`, add `tests/provider-proxy-reuse.test.ts`.

- [ ] Verify in a loopback proxy fixture that two serial eligible HTTPS reads should share one tunnel; verify different proxy configurations are isolated and failure does not change the existing fallback contract. Run test and observe the current two-tunnel behavior.
- [ ] Share a bounded lifetime-managed Undici dispatcher for each configured proxy, including the provider-funding read path. Retain timeout, cooldown, and strict static-IP behavior; release dispatchers only on rotation/shutdown. Keep per-request business caching rules unchanged here.
- [ ] Run the fixture and full broker suite; compare tunnel counters for a scripted idle and quote-heavy workload.

### Task 2: Remove unnecessary idle traffic

**Files:** TronixRent `src/broker/provider-funding.ts`, `src/broker/router.ts`, `src/broker/payment-watcher.ts`, existing provider funding tests.

- [ ] Test that repeated idle scheduler ticks do not run the full matrix of provider price, balance and deposit requests. Test that suspected low balance causes a fresh bounded balance check and existing funding safeguards still block execution on uncertainty.
- [ ] Separate background monitoring for allowlisted providers from fresh balance/deposit reads required for actual funding. Coalesce equivalent periodic checks without extending stale data into a purchase decision. Count by provider and source (scheduled funding, dashboard, quote, status), without metadata that can identify a transaction.
- [ ] Verify before/after with replay and monitor real passive QuotaGuard rate after authorized rollout. Keep Medium until the observed demand justifies a lower tier.
