# Wallet recovery runner

Scheduled, push-triggered, repository-dispatch, and manual `publish` runs only
process confirmed draft PR requests. They have separate permissions and
concurrency from production, do not use an environment, and never receive
Heroku credentials.

Production is disabled by default. A deploy or restart needs a confirmed Ops
request, a manual workflow run on `main`, and the
`wallet-recovery-production` GitHub environment. The API authorizes only that
action and request ID, bound to the signed run and attempt. Deploy also requires
the explicit reviewed commit SHA in the request and uses that commit's tracked
root tree. The runner calls only `fourteen-wallet-api-recovery`.

## Activation and migration

1. Ship the API change using the existing separately verified deployment path.
   Keep `OPS_GITHUB_PRODUCTION_ENABLED` unset or false during cutover. The old
   `/runner-config` endpoint must return 410 after the cutover; only the new
   `/production-authorization` endpoint is used and it returns no credentials.
2. In the wallet repository's GitHub settings, create
   `wallet-recovery-production` before enabling production. Restrict deployment
   branches to `main`, require an independent reviewer, enable **Prevent
   self-review**, and disallow bypassing the protection rules. Verify these
   controls are actually available for the repository's plan and visibility.
   If required reviewers or the protection settings are unavailable, leave
   automated production disabled and use the existing separately verified
   manual deployment path.
3. Give a dedicated Heroku identity only the required access to
   `fourteen-wallet-api-recovery`. Store its credential as
   `WALLET_RECOVERY_HEROKU_API_KEY` **only in the GitHub environment**. Do not
   define that name as a repository or organization secret. Do not reuse or
   copy the legacy API-side Heroku credential. Remove obsolete API variables
   `OPS_REMOTE_HEROKU_API_KEY`, `OPS_REMOTE_HEROKU_EMAIL`, and
   `OPS_WALLET_HEROKU_APP_NAME` after checking any external consumers; revoke
   the retired key through the normal credential rotation process.
4. Set the API's `OPS_GITHUB_TRUSTED_WORKFLOW_SHA` to the exact reviewed
   workflow commit on `main` (the Actions run must use that same root commit).
   Keep the API and GitHub OIDC audience aligned, default `4teen-ops-runner`.
   After reviewing the settings above, enable the API's non-secret
   `OPS_GITHUB_PRODUCTION_ENABLED=true`. Unsetting it does not disable publish.
   Moving `main` changes the run SHA; update the pin only after reviewing the
   new commit.
5. Confirm an Ops `deploy` request with the full reviewed `approvedSha` (or a
   `restart` request). In Actions → **Ops Remote Runner** → **Run workflow**,
   select `main`, choose `deploy` or `restart`, and enter the exact confirmed
   `request_id`. A different pending request is never selected automatically.
   At the environment gate, the reviewer should match the operation, request ID
   and approved SHA to the Ops record before approval.
6. Do not recycle a pre-cutover running claim or retry an ambiguous Heroku
   result automatically. Reconcile the provider result and Ops record first;
   if another attempt is required, use a new confirmed request. Do not roll
   back to the HTTP credential-delivery endpoint.
