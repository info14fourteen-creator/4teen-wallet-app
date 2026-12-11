# Incoming push revocation fence

## Cutover

1. Apply `src/db/migrations/20261211_incoming_push_revocation_fence.sql` after the existing incoming/outgoing push migrations, **before** rolling out the API code. API startup does not apply SQL migrations. The migration is additive: `subscription_scope` is a trailing nullable column with no default. The old four-value `INSERT INTO incoming_push_challenges VALUES (...)` still targets the first four columns; PostgreSQL fills the fifth with `NULL`.
2. Check schema readiness using the API's database and search path. The following read-only check must return `true` before rollout:

   ```sql
   SELECT EXISTS (
     SELECT 1 FROM pg_attribute
     WHERE attrelid = to_regclass('incoming_push_challenges')
       AND attname = 'subscription_scope' AND NOT attisdropped AND NOT attnotnull
   ) AND EXISTS (
     SELECT 1 FROM pg_index
     WHERE indexrelid = to_regclass('incoming_push_challenges_by_subscription')
       AND indisvalid
   ) AS revocation_fence_ready;
   ```

3. Roll out the API and drain all old API instances and their in-flight requests. Do not rely on the fence while an old instance can still register or revoke. Leave the additive column in place if rolling back the binary; rolling back the binary removes the guarantee.

Existing device rows and the client wire format are unchanged. Unconsumed challenges issued by the old binary have no scope and the new API rejects them; clients need a fresh challenge. No mobile rebuild is required. A generic API health response is not a schema readiness check. Without the migration, challenge, registration and valid revocation requests fail closed with a generic `503`; a failed revocation is not acknowledged as `204`. The API's feature flag still governs challenge and registration availability, and does not disable revocation.

## Ordering guarantee

Challenge issuance, registration commit and revocation are serialized per wallet and subscription secret hash. Revocation removes all earlier challenges and the device in one transaction, even if the device has not yet been created. Registration checks and consumes the challenge under the same lock before writing the device. No request credentials or signed proofs are logged by these paths.

A delayed challenge can arrive after revocation and create a **new unsigned challenge**. That does not create a subscription. After a client deadline rejects the request, the client does not sign the late response; the renewal guard also checks opt-out/invalidation before signing and before registration. A genuine re-opt-in can obtain a fresh challenge and sign it, including with the same subscription secret. The server can't infer a client's UI intent from a fresh valid wallet proof; the fence covers authorizations issued before revocation, not a client that signs a new challenge afterwards.

For local or CI verification, apply the migration in every fixture database that exercises push registration, including the swap-relay integration database.
