# Wallet signing after app suspension — implementation plan

**Goal:** Keep the existing one-confirmation job when the user switches apps. Never produce a new signature while the wallet is in the OS background or awaiting unlock. Do not treat suspension as a failed transaction.

**Boundary:** This changes live-process recovery. A killed app still reconciles its durable transaction and rental journals; an unsigned, expired, or changed intent is not automatically executed from disk. No signer or private key is moved to a server.

**Approaches:** Keeping the current permanent revocation loses an already paid operation. Simply removing it bypasses the lock. Pause at the shared signing boundary; release it after the current foreground/auto-lock check or a successful normal unlock.

- [ ] First reproduce an approved job that reaches signing while paused, survives repeated app switches, and signs once on resume for each operation type. Run the wallet test before and after changes.
- [ ] Gate rental payment, TRX/TRC20 signing, permit signing and contract execution on the same resume signal. Refresh pre-sign checks if the app was suspended between validation and signing. Keep the existing fee bounds, receipt journals and three-second review handoff.
- [ ] Exercise the approval-to-swap path with one rental, one approval, and one swap in a no-spend test; run mobile tests and typecheck before preparing builds.
