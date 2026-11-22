-- Migration: move the personal user-owned tables out of the live schema for 1.0.0.
--
-- Personal notes, papers, projects, sync state and the features that moved to files
-- (citation alerts, overleaf links, screening, AI proposals, user settings) no longer
-- have a runtime caller on 0.9.8+. This migration does NOT drop them. It moves them
-- into the schema `legacy_archive`, which the API roles cannot reach. Nothing is lost,
-- and the rollback is db/migrations-rollback/0165_drop_personal_tables.sql. The hard
-- drop is db/held/0166_drop_legacy_archive.sql, for 1.0.x.
--
-- Stays live (runtime callers): experiments, experiment_metric_*, lab_snapshots
-- (shared supervisor data), crdt_updates. Archiving them is a later migration, once
-- their callers are gone.
--
-- Kept in public: profiles, organizations, org_memberships, org_invite_codes,
-- shares, share_links, share_link_rate_limits, comments (personal-resource rows
-- are copied to legacy_archive.comments_personal, then removed), blob_objects,
-- crdt_updates, shared_docs, lab_snapshots, experiments, experiment_metric_*, the key
-- tables, api_tokens, sdk_inbox, release_notices, can_access, and the sharing/realtime
-- helpers.
--
-- Moves use ALTER ... SET SCHEMA, so foreign keys, policies and grants travel with
-- their tables (the overleaf_linked_reports -> projects FK stays intact inside the
-- archive). No CASCADE and no DROP.
--
-- Static safety pass (grep over db/migrations/*.sql, last definition of each object):
--  * experiments.project_id -> projects and experiments.related_paper -> papers (0009):
--    FKs dropped, so a live experiment never points into the archive. Rollback re-adds
--    them NOT VALID.
--  * lab_snapshots.project_id -> projects (0108): FK dropped, same as above.
--  * project_keys.project_id -> projects (0038) and crdt_updates.project_id -> projects
--    (0042): FKs dropped, same as above.
--  * experiments sync triggers (0118 stamp, 0134 tombstone/untombstone): dropped, because
--    their functions and sync_tombstones move to the archive. Rollback recreates them.
--  * policies project_keys_owner_select/_write (0038, 0085) and key_epochs_owner_all
--    (0094) named projects: the project-scope branch is removed (no projects table
--    left). Rollback restores the old text.
--  * resource_owner (0153) named archived tables: rewritten to keep only the experiment
--    and lab_snapshot branches (both live). can_view_resource, can_comment_resource,
--    can_edit_resource and the 0044 realtime policies call only resource_owner and the
--    shared_to_* helpers, which name no archived table, so they need no change.
--  * compact_crdt_log (0132) mapped entity types to the archived tables: rewritten to
--    refuse every type. Rollback restores 0132.
--  * delete_user_account_data (0028) named vault_pages, projects, user_settings: rewritten.
--  * Views: experiment_metrics (0115) reads only live metric tables: unchanged.
--  * shares and library_pins resource_type check constraints name no table: unchanged.
--
-- Pre-check, run by hand against production BEFORE applying (commented on purpose;
-- not part of the migration). The first query must return 0. The second must return
-- the five foreign keys this migration drops (5 rows):
--
--   select count(*) from (
--     select user_id from projects
--     union select user_id from papers
--     union select user_id from log_entries
--     union select user_id from reading_lists
--     union select user_id from milestones
--     union select user_id from report_sections
--     union select user_id from vault_pages
--     union select user_id from user_settings
--     union select user_id from tags
--   ) owners
--   where not exists (
--     select 1 from profiles p
--     where p.user_id = owners.user_id and p.exported_097_at is not null
--   );
--
--   select conname from pg_constraint
--   where conname in ('experiments_project_id_fkey', 'experiments_related_paper_fkey',
--                     'project_keys_project_id_fkey', 'crdt_updates_project_id_fkey',
--                     'lab_snapshots_project_id_fkey');
--
-- The profiles.exported_097_at column is added by 0164 (another lane).
--
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then
-- `notify pgrst, 'reload schema';`.
--
-- Before running on production: take a pg_dump first, e.g.
--   docker exec weaveforge-postgres pg_dump -U $POSTGRES_USER -d $POSTGRES_DB -Fc > pre-0165.dump
-- The dump is the backup for the archive too.

create schema if not exists legacy_archive;
revoke all on schema legacy_archive from public, anon, authenticated;

-- 1. Comments on personal resources: copy them to the archive, then remove them
--    from the live table. Experiment and lab_snapshot comments stay.
create table if not exists legacy_archive.comments_personal as
  select * from comments where false;

insert into legacy_archive.comments_personal
  select c.* from comments c
  where c.resource_type in (
    'milestone', 'report_section', 'reading_list',
    'paper', 'vault_page', 'log_entry'
  )
  and not exists (
    select 1 from legacy_archive.comments_personal a where a.id = c.id
  );

delete from comments
where resource_type in (
  'milestone', 'report_section', 'reading_list',
  'paper', 'vault_page', 'log_entry'
);

-- 2. Trigger on auth.users that purged sync tombstones (0159). Account deletion
--    would fail if it kept running after the table moved, so the trigger goes now.
--    The function moves with the archive; the rollback recreates the trigger.
drop trigger if exists sync_tombstones_purge_user on auth.users;

-- 3. Experiments carried the sync triggers (0118, 0134). Their functions move to the
--    archive, so the triggers go first. Rollback recreates them.
drop trigger if exists experiments_sync_stamp on public.experiments;
drop trigger if exists experiments_sync_tombstone on public.experiments;
drop trigger if exists experiments_sync_untombstone on public.experiments;

-- 4. Foreign keys from live tables into projects and papers. Dropped so that live rows
--    do not reference archived rows. Rollback re-adds them NOT VALID.
alter table experiments drop constraint if exists experiments_project_id_fkey;
alter table experiments drop constraint if exists experiments_related_paper_fkey;
alter table project_keys drop constraint if exists project_keys_project_id_fkey;
alter table crdt_updates drop constraint if exists crdt_updates_project_id_fkey;
alter table lab_snapshots drop constraint if exists lab_snapshots_project_id_fkey;

-- 5. Policies that named projects. The project-scope branch is removed; the user and
--    resource branches are unchanged.
alter policy "project_keys_owner_select" on public.project_keys using (false);
alter policy "project_keys_owner_write" on public.project_keys with check (false);

drop policy if exists "key_epochs_owner_all" on public.key_epochs;
create policy "key_epochs_owner_all" on public.key_epochs
  for all
  using (
    (scope = 'user' and scope_id = (select auth.uid()))
    or (scope = 'resource' and resource_owner(
      split_part(reason, ':', 1),
      scope_id
    ) = (select auth.uid()))
  )
  with check (
    (scope = 'user' and scope_id = (select auth.uid()))
    or (scope = 'resource' and resource_owner(
      split_part(reason, ':', 1),
      scope_id
    ) = (select auth.uid()))
  );

-- 6. Sync functions that serve only the archived tables. ALTER FUNCTION SET SCHEMA takes
--    them off the RPC surface; the rollback moves them back.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'sync_stamp', 'sync_prepare', 'sync_changes', 'sync_tombstone',
        'sync_untombstone', 'sync_tombstones_purge_user'
      )
  loop
    execute 'alter function ' || r.sig || ' set schema legacy_archive';
  end loop;
end
$$;

-- 7. resource_owner (0153) named the archived tables. Only the experiment and
--    lab_snapshot branches stay: both tables are live. Other resource types have no
--    owner to resolve, so can_view_resource and can_comment_resource fall through to
--    the shares.
create or replace function resource_owner(rtype text, rid uuid)
returns uuid language sql stable security definer set search_path = public
as $$
  select case rtype
    when 'experiment'   then (select user_id from experiments   where id = rid)
    when 'lab_snapshot' then (select user_id from lab_snapshots where id = rid)
  end
$$;

-- 8. compact_crdt_log (0132) mapped the entity types to the archived tables. None of
--    its types has a live table, so every call refuses. The rollback restores 0132.
create or replace function public.compact_crdt_log(
  p_resource_type text,
  p_resource_id uuid,
  p_upto_id bigint
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  raise exception 'Unknown CRDT resource type %.', p_resource_type
    using errcode = '22023';
end;
$$;

-- 9. Move the personal tables. Order does not matter for SET SCHEMA.
do $$
declare
  t text;
begin
  foreach t in array array[
    'reader_annotations', 'annotation_pins', 'annotation_quotation_types',
    'paper_locus_anchors', 'paper_field_values', 'paper_field_defs', 'paper_tags',
    'paper_relations', 'reading_list_items', 'screening_decisions', 'citation_alert_tracks',
    'library_pins', 'overleaf_workshop_sessions', 'overleaf_linked_reports',
    'overleaf_connections', 'ai_audit_records', 'ai_proposals', 'project_integrations',
    'user_settings', 'vault_pages', 'log_entries', 'report_sections', 'milestones',
    'tags', 'reading_lists', 'papers', 'projects', 'sync_tombstones', 'sync_tables'
  ]
  loop
    execute format('alter table if exists public.%I set schema legacy_archive', t);
  end loop;
end
$$;

-- 10. Account deletion touches only the kept tables. The 0028 version also deleted
--    vault_pages, projects and user_settings, which are archived now.
create or replace function public.delete_user_account_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then
    raise exception 'user id required';
  end if;

  delete from comments where author_id = p_user_id;
  delete from shares where owner_id = p_user_id or recipient_id = p_user_id;
  delete from blob_objects where user_id = p_user_id;
  delete from org_invite_codes where org_id in (select id from organizations where owner_id = p_user_id);
  delete from org_memberships where user_id = p_user_id or org_id in (select id from organizations where owner_id = p_user_id);
  delete from organizations where owner_id = p_user_id;
end;
$$;

-- 11. Nothing in the archive is reachable through the API roles.
revoke all on all tables in schema legacy_archive from public, anon, authenticated;
revoke all on all functions in schema legacy_archive from public, anon, authenticated;

notify pgrst, 'reload schema';
