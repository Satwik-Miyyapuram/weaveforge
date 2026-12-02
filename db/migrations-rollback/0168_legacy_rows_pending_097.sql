-- Rollback for db/migrations/0168_legacy_rows_pending_097.sql.
--
-- Drops legacy_rows_pending_097() only. It touches no table, so it is safe to run before or
-- after 0165 and its rollback. Once it is dropped, the 0.9.8 web old-user gate has no row
-- probe for archived tables, so do not run this while that gate is live.

drop function if exists public.legacy_rows_pending_097();

notify pgrst, 'reload schema';
