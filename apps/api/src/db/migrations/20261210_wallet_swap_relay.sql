CREATE TABLE IF NOT EXISTS wallet_swap_relay (
  id text PRIMARY KEY,
  wallet text NOT NULL,
  access_digest text NOT NULL,
  fingerprint text NOT NULL,
  order_id text UNIQUE,
  payment_hash text UNIQUE,
  swap_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  payload text,
  journal jsonb NOT NULL DEFAULT '{}'::jsonb,
  stage text NOT NULL CHECK (stage IN ('payment', 'approval', 'swap')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'cancelled', 'expired', 'failed', 'confirmed')),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wallet_swap_relay_due ON wallet_swap_relay(next_run_at) WHERE state = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS wallet_swap_relay_one_active ON wallet_swap_relay(wallet) WHERE state = 'pending';
