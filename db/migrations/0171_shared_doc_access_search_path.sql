-- Harden 0161's SECURITY DEFINER function `shared_doc_access(text, uuid)` by
-- pinning `pg_temp` last in its `search_path`, preventing temporary-schema
-- shadowing on unqualified object references (matching 0164 and 0169).
--
-- Safe to replay: ALTER FUNCTION is idempotent.

alter function public.shared_doc_access(text, uuid)
  set search_path = public, pg_temp;

notify pgrst, 'reload schema';
