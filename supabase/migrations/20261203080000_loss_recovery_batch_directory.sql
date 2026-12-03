begin;
-- Originally intended to batch-prefetch the station directory lookup in save_nl_recovery.
-- Migration 20261203080127 (committed by nisar-dropx) already applied this optimization
-- (v_recovery_directory jsonb prefetch + per-person lookup replaced with jsonb lookup).
-- This migration is now a no-op; kept in sequence for history.

-- no-op

notify pgrst, 'reload schema';
commit;
