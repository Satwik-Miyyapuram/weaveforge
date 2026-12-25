-- OCI / self-hosted Postgres only. Applied AFTER 0026_self_host_grants.sql.
--
-- 0026 grants EXECUTE on every function in `public`, USAGE on every sequence,
-- and table CRUD on every table in `public` to authenticated. The deploy script
-- replays it on every `--follow-ups-only` run, which re-opens what base
-- migrations closed (0078, 0118, 0134, 0141, 0151, 0156, 0161, 0169). This file
-- closes them again. Keep it in step with sections 1 and 4 of 0141 and with any
-- later service-role-only tables/RPCs.
--
-- Safe to replay: every revoke/grant is idempotent and guarded against tables
-- or functions absent in older/archived schemas.

revoke execute on function delete_user_account_data(uuid) from public, anon, authenticated;
revoke execute on function check_share_link_rate(text, int, interval) from public, anon, authenticated;
revoke execute on function shared_to_user(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function experiment_metrics_rollup(int, int) from public, anon, authenticated;

grant execute on function delete_user_account_data(uuid) to service_role;
grant execute on function check_share_link_rate(text, int, interval) to service_role;
grant execute on function shared_to_user(text, uuid, uuid) to service_role;
grant execute on function experiment_metrics_rollup(int, int) to service_role;

revoke usage, select, update on sequence experiment_metric_names_id_seq from public, anon, authenticated;
revoke usage, select, update on sequence share_link_rate_limits_id_seq from public, anon, authenticated;

-- Post-0141 service-role-only functions and restricted/internal tables that
-- 0026's blanket grants would otherwise re-open on `--follow-ups-only`.
do $$
begin
  -- 0161: service-role-only co-edit restore & grant revocation RPCs.
  if to_regprocedure('public.shared_doc_restore(text,text,bytea)') is not null then
    revoke all on function public.shared_doc_restore(text, text, bytea) from public, anon, authenticated;
    grant execute on function public.shared_doc_restore(text, text, bytea) to service_role;
  end if;
  if to_regprocedure('public.revoke_grant(uuid,uuid)') is not null then
    revoke all on function public.revoke_grant(uuid, uuid) from public, anon, authenticated;
    grant execute on function public.revoke_grant(uuid, uuid) to service_role;
  end if;

  -- 0169: service-role-only auth mirror deletion RPC.
  if to_regprocedure('public.delete_auth_user_mirror(uuid)') is not null then
    revoke all on function public.delete_auth_user_mirror(uuid) from public, anon, authenticated;
    grant execute on function public.delete_auth_user_mirror(uuid) to service_role;
  end if;

  -- 0078: server-only share-link rate limit table.
  if to_regclass('public.share_link_rate_limits') is not null then
    revoke all on table public.share_link_rate_limits from public, anon, authenticated;
  end if;

  -- 0118/0134/0151: internal sync tables written by definer triggers only.
  if to_regclass('public.sync_tables') is not null then
    revoke insert, update, delete on table public.sync_tables from public, anon, authenticated;
  end if;
  if to_regclass('public.sync_tombstones') is not null then
    revoke insert, update, delete on table public.sync_tombstones from public, anon, authenticated;
  end if;

  -- 0156: release notices are read-only for authenticated users.
  if to_regclass('public.release_notices') is not null then
    revoke insert, update, delete on table public.release_notices from public, anon, authenticated;
  end if;

  -- 0161: files-first server tables with narrower authenticated grants.
  if to_regclass('public.shared_docs') is not null then
    revoke insert, update, delete on table public.shared_docs from public, anon, authenticated;
  end if;
  if to_regclass('public.grants') is not null then
    revoke delete on table public.grants from public, anon, authenticated;
  end if;
  if to_regclass('public.sdk_inbox') is not null then
    revoke update on table public.sdk_inbox from public, anon, authenticated;
    grant update (claimed_by, claimed_until) on table public.sdk_inbox to authenticated;
  end if;
end $$;
