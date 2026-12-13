BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE wallet_swap_relay ADD COLUMN IF NOT EXISTS reservation jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS wallet_relay_one_active_per_kind
  ON wallet_swap_relay(wallet, (COALESCE(journal->>'kind', 'swap'))) WHERE state = 'pending';
-- Old dynos do not yet write the reservation. Protect rolling deployment and
-- rollback from mixing unaccounted jobs with reserved jobs on one wallet.
CREATE OR REPLACE FUNCTION wallet_relay_fence_legacy_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.wallet, 406072));
  IF NEW.state = 'pending' AND EXISTS (
    SELECT 1 FROM wallet_swap_relay r WHERE r.wallet = NEW.wallet AND r.state = 'pending'
      AND (NEW.reservation IS NULL OR r.reservation IS NULL)
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS wallet_relay_fence_legacy_insert ON wallet_swap_relay;
CREATE TRIGGER wallet_relay_fence_legacy_insert BEFORE INSERT ON wallet_swap_relay
  FOR EACH ROW EXECUTE FUNCTION wallet_relay_fence_legacy_insert();
COMMIT;
