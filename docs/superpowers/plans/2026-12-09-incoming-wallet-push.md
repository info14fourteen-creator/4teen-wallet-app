# Incoming Wallet Push Implementation Plan

> Execute test-first: a real PostgreSQL integration test of registration, outbox and feed, then mobile build/type checks.

**Goal:** Notify about confirmed wallet deposits when the app is closed; sync the same event into the existing center.

**Architecture:** On Heroku, the clock owns scanning and delivery. The web API owns registration, wallet proof and authenticated feed. Both use PostgreSQL; validation and event identities match the client scanner. Expo delivers only a generic visible alert.

**Spec:** [Design](../specs/2026-12-09-incoming-wallet-push-design.md).

- [x] Prove real signatures, one-use challenge, token-bound registration and authenticated feed against local Postgres.
- [x] Persist event and jobs atomically; check retry, Expo ticket/receipt and device revocation. Verify one event for duplicate detection and one job per subscribed device.
- [x] Connect opt-in and feed sync on iOS and Android. Keep the foreground fallback and suppress duplicate center entries. Remove remote subscriptions before local wallet data deletion.
- [x] Run unit/type tests and a local Postgres integration test without live transactions.
- [ ] Link APNs and FCM in Expo, build with the native push configuration and verify closed-app delivery on both platforms before rollout.

## Release procedure

1. Apply `apps/api/src/db/migrations/20261209_incoming_push.sql` using the wallet API database migration process. Use the separate wallet API clock, not the rental service.
2. Attach APNs and FCM v1 to the existing Expo project. Keep credential files private. For Android, supply a matching Firebase configuration through `WALLET_GOOGLE_SERVICES_FILE`. Use the Apple provisioning profile matching `WALLET_APNS_ENV` (development for local signing, production for store distribution).
3. Generate the native configuration with `WALLET_INCOMING_PUSH=true` before creating push-enabled builds; ensure the local generated native directories have applied that config. If enhanced push security is enabled in Expo, configure the server-only `INCOMING_PUSH_EXPO_TOKEN`.
4. Enable `INCOMING_PUSH_ENABLED` first in the isolated test deployment and verify the acceptance cases in the design. Inspect worker lag, API volume and receipts before any broader rollout.
