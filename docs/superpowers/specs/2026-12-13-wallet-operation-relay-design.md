# One rental flow for Swap and token Send

Move planning and execution policy to the Wallet API. Keep review, checks
against the user's intent, and signing in the wallet. The scope excludes
direct TRX Send, other business operations and app-store submission.

## Approaches

* Patching the two existing clients independently leaves routing and signing
  ceilings tied to app releases.
* A provider-neutral plan plus the existing durable swap queue makes the
  server the source for resource and pricing policy without delegating
  signing. This is the approved approach.
* Allowing the API to sign or giving it a general-purpose spending mandate
  is out of scope.

## Contract

The API prepares a versioned operation for a fixed intent, returns the
fee ceilings and a single optional managed rental, then accepts only the
exact signed steps and capability proof. The mobile client validates
contract method, addresses, raw amount, deadline and total fee, and
signs during one existing device approval. It does not pay on an
ambiguous handoff or fall back to broadcasting that intent locally.

TronixRent remains the authority for provider pricing, eligibility,
capacity, terms and replacement routing. Only an eligible quote that
covers the complete positive deficit may be opened; zero Energy remains
Bandwidth-only. Swap preserves its restricted provider policy. The
worker checks the original order, actual on-chain resources, expiry
and exact signed limits before submitting. No automatic second payment
or new signature when a paid package falls short.

Reuse the same encrypted queue, dispatch claims and reconciliation.
Older swap clients and their accepted jobs remain compatible.
Test the lifecycle with synthetic private keys, isolated storage and
RPC/broker fixtures that cannot broadcast. Heroku smoke tests are
read-only. Build and install signed QA binaries only; never submit.
