-- Rollback for db/migrations/0171_shared_doc_access_search_path.sql.
--
-- Restores 0161's `search_path = public` on `shared_doc_access(text, uuid)`.
-- Lossless in data; minor search-path hardening regression.

alter function public.shared_doc_access(text, uuid)
  set search_path = public;

notify pgrst, 'reload schema';
