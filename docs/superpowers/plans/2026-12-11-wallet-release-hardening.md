# Wallet release hardening plan

**Goal:** Fix the confirmed PIN and deployment controls first, then make cancellation and multi-wallet notifications reliable and produce two QA builds.

**Architecture:** Authorize PIN mutations at the credential storage boundary and issue runner credentials only to the exact approved deployment. Keep swap cancellation and chain reconciliation distinct. Synchronize per-wallet subscriptions using the existing address-scoped notification center.

**Tech stack:** Expo React Native, GitHub Actions, Express, PostgreSQL.

**Spec:** User instructions following the 4TEEN 1.0.12 security and release review.

## Constraints and review focus

- No live transactions, rental purchases, provider probes, secrets disclosure, or store submission. Tests use fake transaction data and isolated local PostgreSQL.
- Preserve already paid orders. Never turn an ambiguous send into authorization to rebroadcast, recharge, or discard a pending payment.
- Refuse first-time PIN setup when a PIN already exists; independently authorize change and disable operations. Keep normal legitimate flows on both platforms.
- CI must report check failures, run mobile TypeScript and the full mobile and API tests, and cover swap/push PostgreSQL tests.
- Preserve ordinary status checks and opt-in. Updating a subscription must not subscribe a previously disabled wallet or mix notification feeds.

## Tasks

- [ ] PIN: cover create/change/disable, credential mismatch, shared QA passcodes and guarded routing; verify focused tests and mobile TypeScript.
- [ ] Deploy: remove secrets from dispatch; pin the control plane, OIDC identity, claim, and approval revision, or disable unsafe automation pending an explicit approved revision. Verify focused API and CI-config tests without credential use.
- [ ] CI: test step exit statuses, add real package checks, and provide distinct ephemeral databases for integration tests.
- [ ] Swap: stop new sends when cancellation is accepted, keep reconciliation for already claimed payment/approval, and release a proven unpaid failed or expired job. Verify against local PostgreSQL with fake network outcomes.
- [ ] Push: refresh opt-in wallets independently of wallet selection, avoid duplicate device/subscription work, and verify per-wallet dispatch/feed behavior locally.
- [ ] Delivery: verify changed paths independently, push to the existing QA PR, build signed iOS and Android QA packages, and verify the installed iPhone build number. Do not submit to stores.
