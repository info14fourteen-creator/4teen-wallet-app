BEGIN;

CREATE TABLE IF NOT EXISTS ambassadors (
  ambassador_wallet TEXT PRIMARY KEY,
  slug TEXT,
  exists_on_chain BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT FALSE,
  self_registered BOOLEAN NOT NULL DEFAULT FALSE,
  manual_assigned BOOLEAN NOT NULL DEFAULT FALSE,
  override_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  current_level INTEGER NOT NULL DEFAULT 0,
  override_level INTEGER NOT NULL DEFAULT 0,
  effective_level INTEGER NOT NULL DEFAULT 0,
  reward_percent NUMERIC(12,4) NOT NULL DEFAULT 0,
  slug_hash TEXT,
  meta_hash TEXT,
  created_at_chain BIGINT,
  total_buyers NUMERIC(78,0) NOT NULL DEFAULT 0,
  total_volume_sun NUMERIC(78,0) NOT NULL DEFAULT 0,
  total_rewards_accrued_sun NUMERIC(78,0) NOT NULL DEFAULT 0,
  total_rewards_claimed_sun NUMERIC(78,0) NOT NULL DEFAULT 0,
  claimable_rewards_sun NUMERIC(78,0) NOT NULL DEFAULT 0,
  last_chain_sync_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ambassadors_slug_unique ON ambassadors (lower(slug)) WHERE slug IS NOT NULL;

CREATE TABLE IF NOT EXISTS buyers (
  buyer_wallet TEXT PRIMARY KEY,
  bound_ambassador_wallet TEXT,
  first_purchase_tx_hash TEXT,
  first_purchase_at TIMESTAMPTZ,
  last_purchase_tx_hash TEXT,
  last_purchase_at TIMESTAMPTZ,
  last_chain_sync_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS buyer_bindings (
  id BIGSERIAL PRIMARY KEY,
  buyer_wallet TEXT NOT NULL,
  ambassador_wallet TEXT,
  old_ambassador_wallet TEXT,
  binding_at TIMESTAMPTZ,
  source TEXT,
  event_name TEXT,
  binding_tx_hash TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS buyer_bindings_ambassador_idx ON buyer_bindings (lower(ambassador_wallet), binding_at DESC);

CREATE TABLE IF NOT EXISTS purchases (
  id BIGSERIAL PRIMARY KEY,
  tx_hash TEXT UNIQUE NOT NULL,
  purchase_id TEXT,
  buyer_wallet TEXT,
  purchase_amount_sun NUMERIC(78,0),
  owner_share_sun NUMERIC(78,0),
  token_amount_raw NUMERIC(78,0),
  token_block_number BIGINT,
  token_block_time TIMESTAMPTZ,
  candidate_slug_hash TEXT,
  candidate_ambassador_wallet TEXT,
  resolved_ambassador_wallet TEXT,
  has_candidate_referral BOOLEAN NOT NULL DEFAULT FALSE,
  controller_processed BOOLEAN NOT NULL DEFAULT FALSE,
  controller_processed_tx_hash TEXT,
  controller_processed_at TIMESTAMPTZ,
  controller_reward_sun NUMERIC(78,0),
  controller_owner_part_sun NUMERIC(78,0),
  controller_level INTEGER,
  processing_error TEXT,
  status TEXT NOT NULL DEFAULT 'detected',
  binding_at_used TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS purchases_ambassador_idx ON purchases (lower(resolved_ambassador_wallet), token_block_time DESC);
CREATE INDEX IF NOT EXISTS purchases_buyer_idx ON purchases (lower(buyer_wallet));

CREATE TABLE IF NOT EXISTS controller_purchase_allocations (
  id BIGSERIAL PRIMARY KEY,
  purchase_id TEXT UNIQUE NOT NULL,
  tx_hash TEXT NOT NULL,
  buyer_wallet TEXT,
  ambassador_wallet TEXT,
  purchase_amount_sun NUMERIC(78,0),
  owner_share_sun NUMERIC(78,0),
  reward_sun NUMERIC(78,0),
  owner_part_sun NUMERIC(78,0),
  level INTEGER,
  allocated_at TIMESTAMPTZ,
  allocation_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ambassador_reward_withdrawals (
  id BIGSERIAL PRIMARY KEY,
  ambassador_wallet TEXT NOT NULL,
  amount_sun NUMERIC(78,0) NOT NULL,
  tx_hash TEXT UNIQUE NOT NULL,
  block_time TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ambassador_reward_withdrawals_wallet_idx ON ambassador_reward_withdrawals (lower(ambassador_wallet));

COMMIT;
