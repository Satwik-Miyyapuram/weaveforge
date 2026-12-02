-- Migration: account deletion removes the OCI copy of the auth user.
--
-- Sign-in lives in Supabase; the relay keeps a copy of each user in this
-- database's auth.users (0025 self-host stub) so foreign keys hold. Account
-- deletion removed the Supabase user and ran delete_user_account_data, but
-- never this copy, so the ON DELETE CASCADE keys to auth.users never fired:
-- api_tokens kept resolving, share_links stayed live, shared_docs and grants
-- stayed open to grantees, and the profile row kept the email.
--
-- The relay calls this right after delete_user_account_data, before it deletes
-- the Supabase user. Deleting the row cascades through every table keyed to
-- auth.users; keys declared ON DELETE SET NULL (supervisor_id, crdt author)
-- are cleared instead.

create or replace function public.delete_auth_user_mirror(p_user_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from auth.users where id = p_user_id;
$$;

revoke all on function public.delete_auth_user_mirror(uuid) from public, anon, authenticated;
grant execute on function public.delete_auth_user_mirror(uuid) to service_role;

notify pgrst, 'reload schema';
