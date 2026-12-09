ALTER TABLE incoming_push_devices ADD COLUMN IF NOT EXISTS outgoing boolean NOT NULL DEFAULT false;
ALTER TABLE incoming_push_devices ADD COLUMN IF NOT EXISTS outgoing_start_ms bigint;
CREATE TABLE IF NOT EXISTS outgoing_push_watches (
  wallet text NOT NULL REFERENCES incoming_push_wallets(wallet) ON DELETE CASCADE,
  tx_id text NOT NULL CHECK (tx_id ~ '^[a-f0-9]{64}$'),
  purpose text NOT NULL CHECK (purpose IN (
    'send_transfer', 'swap', 'direct_buy', 'ambassador_registration', 'ambassador_withdraw', 'liquidity_execute'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  next_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, tx_id)
);
CREATE INDEX IF NOT EXISTS outgoing_push_watches_due ON outgoing_push_watches(next_at);
