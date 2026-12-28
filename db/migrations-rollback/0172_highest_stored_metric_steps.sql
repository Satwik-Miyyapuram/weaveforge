-- Rollback for db/migrations/0172_highest_stored_metric_steps.sql.
--
-- Drops `public.highest_stored_metric_steps(uuid[], text[])`. Lossless in data;
-- roll back the relay server before running this, because SDK metric ingest
-- calls this RPC.
--
-- Safe to run more than once, and a no-op if 0172 was never applied.

drop function if exists public.highest_stored_metric_steps(uuid[], text[]);

notify pgrst, 'reload schema';
