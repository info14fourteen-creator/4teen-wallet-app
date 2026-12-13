# Incoming transfer push notifications

Status: implemented behind opt-in build and server flags; live APNs/FCM delivery has not been verified. The Lottie bell and local center do not require this rollout.

## Behavior

After the user opts in, a confirmed incoming TRX, USDT, or 4TEEN transfer
generates a visible system alert even when 4TEEN is not running. The lock
screen alert says a transfer arrived but contains no wallet address, amount
or token symbol. The in-app center shows the validated amount after unlock.
Opening a push never unlocks or switches the wallet by itself. The first
opt-in establishes a baseline and does not alert on previous activity.

The app downloads any missing center entries on open and resume, even if
the OS suppressed or dropped the push. Pushes, server sync and the existing
foreground scan share the same event key (transaction hash, asset, wallet).
Watch-only wallets and custom tokens retain local scanning; remote
subscriptions initially require proof of wallet ownership and cover the
standard token allowlist.

## Delivery choice

Use the existing 4TEEN Expo project and its APNs/FCM v1 transport. Direct
APNs and FCM are viable but would require maintaining separate provider
integrations. Device-only background tasks cannot reliably notify after
termination. Use alert notifications, not a silent-push callback.

## Data and permissions

- An explicit notifications setting requests OS permission. A short-lived,
  one-use, domain-separated challenge binds the wallet, installation and
  push-token digest. Sign the challenge locally, never upload a private key
  or a signed transaction. Support token replacement and revocation, and
  expire inactive subscriptions. Revocation on wallet deletion is separate
  from clearing local cache; settings should show when it cannot be verified.
- A wallet API worker scans only subscribed wallets using the existing TRON
  gateway, once per wallet regardless of number of devices. Keep cursors
  across restarts, bound polling and page work, and use confirmed TRC20
  receipts. Do not use TronixRent or QuotaGuard for this traffic.
- Atomically save confirmed events and delivery jobs in Postgres. Enforce a
  unique event key per wallet and unique jobs per subscription/event. Process
  jobs with leases and retry transient failures; handle Expo receipts and
  retire invalid tokens. Use authenticated center sync and bounded retention.
  The fetch response, not the push payload, supplies financial details.
- Put worker and API behind a feature flag. Do not start provider traffic
  before readiness checks, migrations, and an explicit rollout step.

## Deployment and acceptance

The Expo project currently has neither a linked APNs key nor an FCM v1
service account for me.fourteen.wallet. Android also needs its Firebase
app config, and iOS needs the Push Notifications capability and a matching
profile. Link credentials in the project dashboards; keep private keys out
of the repo. A native build on each platform is required.

On a physical iPhone and a Play-enabled Android device, use an isolated
test subscription and a confirmed-event fixture with no real transfer:
close the application, receive one alert, open the wallet, and see one
entry. Repeat with delivery denied, token replaced, duplicate observation,
process restart, and wallet removal. Test no alert for failed, self, or
wallet-initiated swap activity. Measure worker lag and request volume
separately from any existing wallet quote traffic.
