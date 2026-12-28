-- OCI / self-hosted Postgres only. Applied AFTER 0026_self_host_grants.sql.
--
-- 0026 grants EXECUTE on every function in `public`, USAGE on every sequence,
-- and table CRUD on tables in `public` to authenticated. The deploy script
-- replays it on every `--follow-ups-only` run, which re-opens what base
-- migrations closed (0061, 0072, 0078, 0112, 0114, 0118, 0123, 0125, 0129,
-- 0134, 0137, 0141, 0144, 0149, 0151, 0156, 0161, 0169). This file closes them
-- again. Keep it in step with sections 1 and 4 of 0141 and with any later
-- service-role-only tables/RPCs.
--
-- Safe to replay: every revoke/grant is idempotent and guarded against tables,
-- sequences, or functions absent in older/archived schemas (including after
-- held 0165/0167 archive legacy tables).

do $$
begin
  -- 0141: server-only RPCs and internal sequences.
  if to_regprocedure('public.delete_user_account_data(uuid)') is not null then
    revoke all on function public.delete_user_account_data(uuid) from public, anon, authenticated;
    grant execute on function public.delete_user_account_data(uuid) to service_role;
  end if;
  if to_regprocedure('public.check_share_link_rate(text,int,interval)') is not null then
    revoke all on function public.check_share_link_rate(text, int, interval) from public, anon, authenticated;
    grant execute on function public.check_share_link_rate(text, int, interval) to service_role;
  end if;
  if to_regprocedure('public.shared_to_user(text,uuid,uuid)') is not null then
    revoke all on function public.shared_to_user(text, uuid, uuid) from public, anon, authenticated;
    grant execute on function public.shared_to_user(text, uuid, uuid) to service_role;
  end if;
  if to_regprocedure('public.experiment_metrics_rollup(int,int)') is not null then
    revoke all on function public.experiment_metrics_rollup(int, int) from public, anon, authenticated;
    grant execute on function public.experiment_metrics_rollup(int, int) to service_role;
  end if;

  if to_regclass('public.experiment_metric_names_id_seq') is not null then
    revoke usage, select, update on sequence public.experiment_metric_names_id_seq from public, anon, authenticated;
  end if;
  if to_regclass('public.share_link_rate_limits_id_seq') is not null then
    revoke usage, select, update on sequence public.share_link_rate_limits_id_seq from public, anon, authenticated;
  end if;

  -- 0061/0072/0129/0137/0149: service-role-only API/MCP/plan-feed token resolvers.
  if to_regprocedure('public.resolve_api_token(bytea)') is not null then
    revoke all on function public.resolve_api_token(bytea) from public, anon, authenticated;
    grant execute on function public.resolve_api_token(bytea) to service_role;
  end if;
  if to_regprocedure('public.api_token_scopes(bytea)') is not null then
    revoke all on function public.api_token_scopes(bytea) from public, anon, authenticated;
    grant execute on function public.api_token_scopes(bytea) to service_role;
  end if;
  if to_regprocedure('public.resolve_mcp_relay_token(bytea)') is not null then
    revoke all on function public.resolve_mcp_relay_token(bytea) from public, anon, authenticated;
    grant execute on function public.resolve_mcp_relay_token(bytea) to service_role;
  end if;
  if to_regprocedure('public.resolve_plan_feed_token(bytea)') is not null then
    revoke all on function public.resolve_plan_feed_token(bytea) from public, anon, authenticated;
    grant execute on function public.resolve_plan_feed_token(bytea) to service_role;
  end if;

  -- 0123: service-role-only sync DDL preparation RPC.
  if to_regprocedure('public.sync_prepare()') is not null then
    revoke all on function public.sync_prepare() from public, anon, authenticated;
    grant execute on function public.sync_prepare() to service_role;
  end if;

  -- 0125: service-role-only atomic org creation & join RPCs (accept p_user_id).
  if to_regprocedure('public.create_organization_atomic(uuid,text,jsonb)') is not null then
    revoke all on function public.create_organization_atomic(uuid, text, jsonb) from public, anon, authenticated;
    grant execute on function public.create_organization_atomic(uuid, text, jsonb) to service_role;
  end if;
  if to_regprocedure('public.join_organization_atomic(uuid,uuid,uuid,text,uuid)') is not null then
    revoke all on function public.join_organization_atomic(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
    grant execute on function public.join_organization_atomic(uuid, uuid, uuid, text, uuid) to service_role;
  end if;

  -- 0144: service-role-only metric chunk maintenance RPCs.
  if to_regprocedure('public.experiment_metric_chunks_supersede(uuid,int,int)') is not null then
    revoke all on function public.experiment_metric_chunks_supersede(uuid, int, int) from public, anon, authenticated;
    grant execute on function public.experiment_metric_chunks_supersede(uuid, int, int) to service_role;
  end if;
  if to_regprocedure('public.experiment_metric_chunks_dedupe()') is not null then
    revoke all on function public.experiment_metric_chunks_dedupe() from public, anon, authenticated;
    grant execute on function public.experiment_metric_chunks_dedupe() to service_role;
  end if;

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

  -- 0078: server-only share-link rate limit & org invite code tables.
  if to_regclass('public.share_link_rate_limits') is not null then
    revoke all on table public.share_link_rate_limits from public, anon, authenticated;
    grant all on table public.share_link_rate_limits to service_role;
  end if;
  if to_regclass('public.org_invite_codes') is not null then
    revoke all on table public.org_invite_codes from public, anon, authenticated;
    grant all on table public.org_invite_codes to service_role;
  end if;

  -- 0112: published lab snapshots are immutable.
  if to_regclass('public.lab_snapshots') is not null then
    revoke update on table public.lab_snapshots from public, anon, authenticated;
  end if;

  -- 0114: metric name dictionary is written only via experiment_metric_name_id().
  if to_regclass('public.experiment_metric_names') is not null then
    revoke insert, update, delete on table public.experiment_metric_names from public, anon, authenticated;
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
