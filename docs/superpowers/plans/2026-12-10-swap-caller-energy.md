# Swap caller Energy implementation plan

**Goal:** Rent only the caller's deficit, not the total Energy of a sponsored SUN.io execution.

**Scope:** Share the same snapshot calculation between review and pre-broadcast execution. Verify the router identity, caller share, sponsor limit and sponsor's current available Energy. Fall back to the full estimate if any proof is missing. Recheck after a paid delivery or a return from background, without authorizing a second payment. Never sign or broadcast in regression tests.

- [x] Reproduce the observed split (498,682 total; 4,987 caller) and the constrained/no-sponsor fallback with real review and execution fixtures.
- [x] Fetch the sponsor snapshot once per review and once per fresh execution simulation; apply the same formula in both paths. Leave non-Swap paths unchanged.
- [x] Verify enough caller Energy can produce a Bandwidth-only quote; keep the existing no-extra-payment and safe resource recheck tests.
- [x] Run mobile tests and typecheck; verify the official router's live ratio read-only. 550 tests passed, and the projected 4,987 Energy matches the confirmed receipt exactly. The change is not installed on a test device.

**Not covered:** This change doesn't remove the platform's foreground signing gate or add server custody of signed transactions. A durable relay would be a separate protocol change and must preserve intent, expiry, cancellation and payment idempotency.
