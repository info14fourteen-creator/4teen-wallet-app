# Shared wallet view implementation plan

**Goal:** Keep balances, wallet history, and notices synchronized for one wallet address across screens.

**Architecture:** Publish an address-scoped view with the last successful portfolio, one wallet history stream and the persisted notification center. Wallet history remains indexed chain data, while notices use verified receipts and cannot certify spendable balance. Keep token-specific pagination and fresh execution checks separate; they have different semantics from the wallet feed.

**Spec:** Continue [the first migration](2026-12-10-wallet-state-refresh.md). No on-chain writes, charges, rental purchases or store submissions.

- [x] Prove a delayed history page cannot replace a newer one and simultaneous readers share a request for the same wallet revision.
- [x] Publish fresh history, notices and balances to address-scoped subscribers; preserve last data on read error. Update Wallet, token details and Connections; do not hide confirmed history because an alert is late.
- [x] Use live portfolio selectors on asset and balance surfaces, retain raw decimals in Swap and preserve selections during updates. Shared wallet selector shows the same total.
- [x] Run regression suite and TypeScript; check closed-process FCM in an isolated Android QA app with the current feed and center code.
- [x] Check both directions of 4TEEN/TRX against SUN.io via read-only contract simulation. Reject unfillable direct hookless V4 routes before payment, enforce the full fill in the router call and verify Permit2 signing offline. An authorized live sell was not performed.
- [ ] Repeat closed-app APNs on the updated iPhone build without using a production wallet or replacing the installed app with a fixture. Prior QA success does not cover the updated build; no new isolated wallet was registered.
