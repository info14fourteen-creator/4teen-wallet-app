CREATE TABLE IF NOT EXISTS incoming_push_wallets (
  wallet text PRIMARY KEY, cursor jsonb NOT NULL, next_scan timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS incoming_push_challenges (
  id uuid PRIMARY KEY, message text NOT NULL, binding text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS incoming_push_devices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  wallet text NOT NULL REFERENCES incoming_push_wallets(wallet) ON DELETE CASCADE,
  secret_hash text NOT NULL, token text NOT NULL, locale text NOT NULL,
  start_ms bigint NOT NULL, expires_at timestamptz NOT NULL,
  UNIQUE(wallet, secret_hash), UNIQUE(wallet, token)
);
CREATE TABLE IF NOT EXISTS incoming_push_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  wallet text NOT NULL REFERENCES incoming_push_wallets(wallet) ON DELETE CASCADE,
  event_key text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(wallet, event_key)
);
CREATE INDEX IF NOT EXISTS incoming_push_wallet_feed ON incoming_push_events(wallet, seq);
CREATE TABLE IF NOT EXISTS incoming_push_jobs (
  event_seq bigint NOT NULL REFERENCES incoming_push_events(seq) ON DELETE CASCADE,
  device_id bigint NOT NULL REFERENCES incoming_push_devices(id) ON DELETE CASCADE,
  next_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
  ticket text, done boolean NOT NULL DEFAULT false,
  PRIMARY KEY(event_seq, device_id)
);
CREATE INDEX IF NOT EXISTS incoming_push_due ON incoming_push_jobs(next_at) WHERE NOT done;
CREATE INDEX IF NOT EXISTS incoming_push_scans ON incoming_push_wallets(next_scan);
CREATE INDEX IF NOT EXISTS incoming_push_challenge_expiry ON incoming_push_challenges(expires_at);
