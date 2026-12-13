-- Run only after all serving workers run the reservation-aware release.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM wallet_swap_relay WHERE state='pending' AND reservation IS NULL) THEN
    RAISE EXCEPTION 'Relay still has a pending legacy reservation';
  END IF;
  IF to_regclass('wallet_relay_one_active_per_kind') IS NULL THEN
    RAISE EXCEPTION 'Relay per-kind index is missing';
  END IF;
END;
$$;
DROP INDEX IF EXISTS wallet_swap_relay_one_active;
COMMIT;
