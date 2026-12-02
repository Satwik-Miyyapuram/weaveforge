-- Migration: move the personal user-owned tables out of the live schema for 1.0.0.
--
-- Personal notes, papers, reading lists, vault pages and the features that moved to
-- files (citation alerts, screening, AI proposals and audit, library pins, paper fields
-- and annotations) no longer have a runtime caller on 0.9.8+. This migration does NOT
-- drop them. It moves them into the schema `legacy_archive`, which the API roles cannot
-- reach. Nothing is lost. The rollback is
-- db/migrations-rollback/0165_drop_personal_tables.sql. The hard drop is
-- db/held/0166_drop_legacy_archive.sql, for 1.0.x.
--
-- Held here, not in db/migrations/: scripts/apply-migrations-oci.mjs reads only
-- db/migrations and db/migrations-self-hosted-postgres, so this file is never applied
-- automatically. It is applied by hand, after the prerequisites below.
--
-- PREREQUISITES. Do not apply until all of these hold:
--  * 0164 is applied (it adds profiles.exported_097_at). The guard raises
--    "apply 0164 first" if the column is missing.
--  * 0168 is applied (legacy_rows_pending_097()). The guard runs that probe as each
--    owner of a live personal row and refuses unless every answer is false (NULL refuses).
--  * RELAY-PORT (branch feat/098-relay-port) is merged and released. It removes the
--    relay's use of user_settings, overleaf_*, milestones and projects.
--  * The 0.9.7 auto-publish of plan feeds is live, and the sdk/projects route answers
--    410, so no client still reads the archived tables.
--  * A pg_dump is taken first. The dump is the backup for the archive too:
--      docker exec weaveforge-postgres pg_dump -U $POSTGRES_USER -d $POSTGRES_DB -Fc > pre-0165.dump
--
-- Reruns: safe. The file must run as one transaction (psql -1; the guard refuses
-- otherwise), so it applies fully or not at all. A rerun after a full apply skips the
-- tables already in legacy_archive, copies still-live comments and CRDT rows again
-- (fresh), and does not require the dropped FKs. A rerun after 0167, even a partial
-- one, refuses: roll back 0167 first.
--
-- Kept live, not archived here (runtime callers or a route port still needed):
--  * kept for 1.0.x: needs route port: user_settings, overleaf_connections,
--    overleaf_linked_reports, overleaf_workshop_sessions, milestones, projects.
--  * kept live (unreachable until 0167): project_keys.
--  * kept live: experiments, experiment_metric_*, lab_snapshots (shared supervisor
--    data), crdt_updates (for experiment and lab_snapshot), profiles, organizations,
--    org_memberships, org_invite_codes, shares, share_links, share_link_rate_limits,
--    blob_objects, shared_docs, api_tokens, sdk_inbox, release_notices, the key tables.
--  * kept live: sync_tables, sync_tombstones and the sync_* functions with their
--    triggers. Kept-live tables (milestones, projects, user_settings, ...) still carry
--    sync triggers that write to sync_tombstones, so they cannot move yet.
--
-- Guard limit: reading_list_items and paper_tags have no timestamp columns, so the
-- changed-after check sees them only through their parent row (papers for paper_tags;
-- the list and the listed paper for reading_list_items). Adding a tag to an old paper,
-- or an old paper to an old list, after the export is NOT caught. Such a row is still
-- archived, not lost: it stays in legacy_archive until 0166. project_integrations is
-- compared on its own updated_at, which the before-update trigger from 0128 sets.
-- Tables with created_at but no updated_at, and comments (created_at, resolved_at), show
-- inserts but not later edits, so an edit after the export to such a row is NOT caught
-- either. It is archived as it is now, not lost. CRDT edits on archived documents are
-- checked by their own created_at against the document owner's export. CRDT rows whose
-- document no longer exists belong to no one who could export them; they are archived
-- with the rest, not checked.
-- Rows with no owner, and personal comments with no author, refuse the migration.
--
-- Follow-up: db/held/0167_archive_ported_tables.sql moves the kept-for-1.0.x tables,
-- project_keys and the sync tables and triggers into the archive after RELAY-PORT
-- merges. It is held and never runs here.
--
-- Auth FK question: the GoTrue location of auth.users is not verified here. Nothing in
-- this migration creates or drops an FK on auth.users. Verify on Dev before apply.
--
-- Shares: shares rows that point at archived resources stay live. They are on the 1.0.x
-- cleanup list.
--
-- Rollback FKs: the FKs dropped here are re-added NOT VALID by the rollback, so the
-- rollback needs no row re-check.
--
-- Functions to recheck on Dev before apply. Each one's source must name no archived
-- table after this migration. Run scripts/check-archived-function-refs.sql on Dev (read
-- only) to list every public function that still names one:
--  * resource_owner, can_view_resource, can_comment_resource, can_edit_resource
--  * compact_crdt_log
--  * delete_user_account_data
--  * the 0044 realtime policy helpers that call them
--
--
-- Static safety pass (grep over db/migrations/*.sql, last definition of each object):
--  * experiments.related_paper -> papers (0009): FK dropped, so a live experiment never
--    points into the archive.
--  * overleaf_linked_reports.project_id -> projects (0075): FK dropped; projects stays
--    live until 0167, and the FK would otherwise dangle after that move.
--  * experiments, lab_snapshots, crdt_updates and project_keys -> projects: FKs stay,
--    because projects stays live here.
--  * experiments sync triggers (0118, 0134) and sync functions: untouched, see above.
--  * resource_owner (0153) named archived tables: rewritten to keep only the experiment
--    and lab_snapshot branches (both live). can_view_resource, can_comment_resource,
--    can_edit_resource and the 0044 realtime policies call only resource_owner and the
--    shared_to_* helpers, so they need no change.
--  * compact_crdt_log (0132) mapped entity types to the archived tables: rewritten to
--    refuse every type. Rollback restores 0132.
--  * delete_user_account_data (0028) named archived tables: rewritten to delete the
--    kept tables and every archived table with a user_id, owner_id or author_id column.
--    Archive-to-archive FKs with NO ACTION can block that delete: Dev test item.
--  * Views: experiment_metrics (0115) reads only live metric tables: unchanged.
--  * shares and library_pins resource_type check constraints name no table: unchanged.
--
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then
-- `notify pgrst, 'reload schema';`.
--
-- 0.9.8 web old-user gate: it must use legacy_rows_pending_097() (db/migrations/0168) BEFORE this
-- migration is applied. After 0165 the rows sit in legacy_archive, and the gate falls back to
-- that RPC when the tables are archived.

-- 0. Guard. First statement on purpose: nothing moves unless every owner is exported.
--    Counts failed checks: owners of archived rows with no export marker, or whose rows
--    changed after the export marker, plus owners the 0168 probe reports as pending.
--    Raises (and the transaction rolls back) if the count is above 0.
--    It first locks the 21 tables, comments and crdt_updates until commit, so no row can
--    be written between the guard and the move. That needs one transaction (psql -1):
--    the guard refuses when it runs as its own transaction.
do $$
declare
  tables text[] := array[
    'reader_annotations', 'annotation_pins', 'annotation_quotation_types',
    'paper_locus_anchors', 'paper_field_values', 'paper_field_defs', 'paper_tags',
    'paper_relations', 'reading_list_items', 'screening_decisions', 'citation_alert_tracks',
    'library_pins', 'ai_audit_records', 'ai_proposals', 'project_integrations',
    'vault_pages', 'log_entries', 'report_sections', 'tags', 'reading_lists', 'papers'
  ];
  -- Tables 0167 moves. Any of them in legacy_archive means 0167 ran, fully or in part.
  ported text[] := array[
    'user_settings', 'overleaf_connections', 'overleaf_linked_reports',
    'overleaf_workshop_sessions', 'milestones', 'projects', 'project_keys',
    'sync_tables', 'sync_tombstones'
  ];
  -- CRDT resource type : the archived table holding that document and its owner.
  crdt_docs text[] := array['vault_page:vault_pages', 'report_section:report_sections', 'log_entry:log_entries'];
  t text;
  cols text[];
  ts text;
  src text;
  nullsql text;
  n bigint;
  total bigint := 0;
  -- Empty on purpose. Add a name only after checking it is absent in production.
  known_absent text[] := array[]::text[];
  found uuid[];
  owners uuid[] := array[]::uuid[];
  u uuid;
  prev_sub text;
  oids oid[];
  deps text;
begin
  -- psql -1 sends BEGIN first, so a statement inside it starts after its transaction.
  if transaction_timestamp() = statement_timestamp() then
    raise exception '0165 refused: run it inside one transaction (psql -1), so the guard''s locks hold until the move.';
  end if;

  -- A rerun after 0167 would put back the 0165 account-deletion body, which no longer
  -- reaches the tables 0167 moved. Roll back 0167 first.
  foreach t in array ported
  loop
    if to_regclass('legacy_archive.' || t) is not null then
      raise exception '0165 refused: 0167 is applied (legacy_archive.% exists). Roll back 0167 before rerunning 0165.', t;
    end if;
  end loop;

  -- Hold every source table until commit: no write can slip in after the checks below.
  foreach t in array tables
  loop
    if to_regclass('public.' || t) is not null then
      execute format('lock table public.%I in access exclusive mode', t);
    end if;
  end loop;
  lock table public.comments, public.crdt_updates in exclusive mode;

  -- A live view or a policy on a live table that reads an archived table would keep
  -- reading it by OID after the move, as its owner, past the revoke on legacy_archive.
  select coalesce(array_agg(to_regclass('public.' || x)::oid), array[]::oid[]) into oids
    from unnest(tables) x
   where to_regclass('public.' || x) is not null;
  select string_agg(distinct s.obj, ', ') into deps
    from (
      select 'view ' || v.oid::regclass::text as obj
        from pg_depend d
        join pg_rewrite r on r.oid = d.objid
        join pg_class v on v.oid = r.ev_class
       where d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
         and d.refobjid = any(oids) and v.oid <> all(oids)
      union all
      select 'policy ' || pol.polname || ' on ' || pol.polrelid::regclass::text
        from pg_depend d
        join pg_policy pol on pol.oid = d.objid
       where d.classid = 'pg_policy'::regclass and d.refclassid = 'pg_class'::regclass
         and d.refobjid = any(oids) and pol.polrelid <> all(oids)
    ) s;
  if deps is not null then
    raise exception '0165 refused: live objects still read archived tables: %', deps;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'exported_097_at'
  ) then
    raise exception '0165 refused: profiles.exported_097_at is missing. Apply 0164 first.';
  end if;

  if to_regprocedure('public.mark_exported_097()') is null then
    raise exception '0165 refused: mark_exported_097() is missing. Apply 0164 first.';
  end if;

  if to_regprocedure('public.legacy_rows_pending_097()') is null then
    raise exception '0165 refused: legacy_rows_pending_097() is missing. Apply 0168 first.';
  end if;

  foreach t in array tables
  loop
    -- Rerun: a table an earlier run already archived has no live rows to check.
    if to_regclass('legacy_archive.' || t) is not null then
      if to_regclass('public.' || t) is not null then
        raise exception '0165 refused: % is in both public and legacy_archive', t;
      end if;
      continue;
    end if;

    if to_regclass('public.' || t) is null then
      if t = any(known_absent) then
        continue;
      end if;
      raise exception '0165 refused: archived table public.% is missing and is not on the known-absent list', t;
    end if;

    -- (uid, changed) rows for this table. Owner-less tables take the owner from a parent
    -- row; left joins keep an orphan child as a row with no owner, which refuses below.
    src := case t
      when 'paper_tags' then
        'select p.user_id as uid, greatest(p.created_at, p.updated_at) as changed
           from public.paper_tags x left join public.papers p on p.id = x.paper_id'
      when 'reading_list_items' then
        'select p.user_id as uid, greatest(p.created_at, pp.created_at, pp.updated_at) as changed
           from public.reading_list_items x
           left join public.reading_lists p on p.id = x.list_id
           left join public.papers pp on pp.id = x.paper_id'
      when 'project_integrations' then
        'select p.user_id as uid, greatest(p.created_at, x.updated_at) as changed
           from public.project_integrations x left join public.projects p on p.id = x.project_id'
      when 'screening_decisions' then
        'select x.reviewer_id as uid, x.decided_at as changed from public.screening_decisions x'
      else null
    end;
    nullsql := format('select count(*) from (%s) o where o.uid is null', src);

    if src is null then
      -- Every owner column counts: a row is checked once per owner it names.
      select array_agg(c.column_name::text order by c.column_name) into cols
        from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = t
         and c.column_name in ('user_id', 'owner_id', 'author_id');
      if cols is null then
        raise exception '0165 refused: public.% has no owner column and no parent join in the guard', t;
      end if;

      select 'greatest(' || string_agg(quote_ident(c.column_name), ', ') || ')' into ts
        from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = t
         and c.column_name in ('created_at', 'updated_at');
      if ts is null then
        ts := 'null::timestamptz';
      end if;

      select string_agg(format('select %I as uid, %s as changed from public.%I x', c, ts, t), ' union all ')
        into src
        from unnest(cols) c;
      nullsql := format(
        'select count(*) from public.%I where coalesce(%s) is null',
        t, (select string_agg(quote_ident(c), ', ') from unnest(cols) c)
      );
    end if;

    -- A row no owner can export would be archived unexported: refuse.
    execute nullsql into n;
    if n > 0 then
      raise exception '0165 refused: public.% has % row(s) with no owner, so no one can export them', t, n;
    end if;

    -- A row with no timestamp cannot be shown to predate the export, so it counts as changed.
    execute format(
      'select count(distinct o.uid) from (%s) o
         left join public.profiles p on p.user_id = o.uid
        where o.uid is not null
          and (p.exported_097_at is null or o.changed is null or o.changed > p.exported_097_at)',
      src
    ) into n;
    total := total + n;

    execute format('select array_agg(distinct o.uid) from (%s) o where o.uid is not null', src)
      into found;
    owners := owners || coalesce(found, array[]::uuid[]);
  end loop;

  -- The 0.9.8 gate's own probe, run as each owner of a live personal row. Anything but
  -- false (true, or NULL on schema drift) counts as pending: NULL never reads as clean.
  -- The probe binds auth.uid(), so the guard borrows the legacy claim GUC per owner and
  -- checks auth.uid() really reads it; otherwise the probe would see no caller and say false.
  prev_sub := current_setting('request.jwt.claim.sub', true);
  select coalesce(array_agg(distinct x), array[]::uuid[]) into owners from unnest(owners) x;
  foreach u in array owners
  loop
    perform set_config('request.jwt.claim.sub', u::text, true);
    if auth.uid() is distinct from u then
      raise exception '0165 refused: auth.uid() does not read request.jwt.claim.sub, so legacy_rows_pending_097() cannot be checked';
    end if;
    if public.legacy_rows_pending_097() is distinct from false then
      total := total + 1;
    end if;
  end loop;
  perform set_config('request.jwt.claim.sub', coalesce(prev_sub, ''), true);

  -- Personal comments with no author: no one can export them, and account deletion
  -- could never reach the archived copy.
  select count(*) into n
    from public.comments c
   where c.resource_type in (
           'report_section', 'reading_list',
           'paper', 'vault_page', 'log_entry'
         )
     and c.author_id is null;
  if n > 0 then
    raise exception '0165 refused: % personal comment(s) have no author, so no one can export them', n;
  end if;

  -- Personal comments: authors not exported, or a comment written after the export.
  select count(distinct c.author_id) into n
    from public.comments c
    left join public.profiles p on p.user_id = c.author_id
   where c.resource_type in (
           'report_section', 'reading_list',
           'paper', 'vault_page', 'log_entry'
         )
     and c.author_id is not null
     and (p.exported_097_at is null
          or greatest(c.created_at, coalesce(c.resolved_at, c.created_at)) > p.exported_097_at);
  total := total + n;

  -- CRDT edits on archived documents: checked against the document owner's export, as
  -- the owner exports the document. An edit written after that export was never exported.
  foreach t in array crdt_docs
  loop
    src := coalesce(
      to_regclass('public.' || split_part(t, ':', 2)),
      to_regclass('legacy_archive.' || split_part(t, ':', 2))
    )::text;
    if src is null then
      raise exception '0165 refused: % is in neither public nor legacy_archive', split_part(t, ':', 2);
    end if;
    execute format(
      'select count(distinct d.user_id) from public.crdt_updates u
         join %s d on d.id = u.resource_id
         left join public.profiles p on p.user_id = d.user_id
        where u.resource_type = $1 and d.user_id is not null
          and (p.exported_097_at is null or u.created_at > p.exported_097_at)',
      src
    ) into n using split_part(t, ':', 1);
    total := total + n;
  end loop;

  if total > 0 then
    raise exception '0165 refused: % owner check(s) failed: personal rows not exported, or changed since the 0.9.7 export. Export them first.', total;
  end if;
end
$$;

create schema if not exists legacy_archive;
revoke all on schema legacy_archive from public, anon, authenticated;

-- 1. Comments on personal resources: copy them to the archive, then remove them from
--    the live table. Experiment and lab_snapshot comments stay live. LIKE ... INCLUDING ALL
--    keeps the primary key and indexes.
create table if not exists legacy_archive.comments_personal
  (like public.comments including all);

-- Rerun: a copy whose live row still exists may be stale (comments has no updated_at).
-- Drop it, so the live row is copied again as it is now.
delete from legacy_archive.comments_personal a
where exists (select 1 from public.comments c where c.id = a.id);

insert into legacy_archive.comments_personal
  overriding system value
  select c.* from public.comments c
  where c.resource_type in (
    'report_section', 'reading_list',
    'paper', 'vault_page', 'log_entry'
  )
  and not exists (
    select 1 from legacy_archive.comments_personal a where a.id = c.id
  );

-- Only rows whose copy is in the archive leave the live table.
delete from public.comments c
where c.resource_type in (
  'report_section', 'reading_list',
  'paper', 'vault_page', 'log_entry'
)
and exists (select 1 from legacy_archive.comments_personal a where a.id = c.id);

-- 1b. crdt_updates rows for the archived entity types: copy, then remove.
create table if not exists legacy_archive.crdt_updates_personal
  (like public.crdt_updates including all);

-- Rerun: copy again any row that is still live (see the comments step).
delete from legacy_archive.crdt_updates_personal a
where exists (select 1 from public.crdt_updates u where u.id = a.id);

insert into legacy_archive.crdt_updates_personal
  overriding system value
  select u.* from public.crdt_updates u
  where u.resource_type in ('vault_page', 'report_section', 'log_entry')
  and not exists (
    select 1 from legacy_archive.crdt_updates_personal a where a.id = u.id
  );

delete from public.crdt_updates u
where u.resource_type in ('vault_page', 'report_section', 'log_entry')
and exists (select 1 from legacy_archive.crdt_updates_personal a where a.id = u.id);

-- 2. Foreign keys from live tables into archived tables. Each must exist, or the
--    migration refuses.
do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('experiments', 'experiments_related_paper_fkey'),
      ('overleaf_linked_reports', 'overleaf_linked_reports_project_id_fkey')
    ) as v(tbl, con)
  loop
    if not exists (
      select 1 from pg_constraint k
      join pg_class r on r.oid = k.conrelid
      join pg_namespace n on n.oid = r.relnamespace
      where n.nspname = 'public' and r.relname = c.tbl
        and k.conname = c.con and k.contype = 'f'
    ) then
      -- Rerun: an earlier run dropped the key and archived papers. Nothing to do.
      if to_regclass('legacy_archive.papers') is not null then
        continue;
      end if;
      raise exception '0165 refused: foreign key %.% is missing', c.tbl, c.con;
    end if;
    execute format('alter table public.%I drop constraint %I', c.tbl, c.con);
  end loop;
end
$$;

-- 3. resource_owner (0153) named the archived tables. Only the experiment and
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

-- 4. compact_crdt_log (0132) mapped the entity types to the archived tables. None of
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

-- 5. Move the personal tables. Order does not matter for SET SCHEMA. The kept-live
--    tables and the sync tables are not in this list (see the header). Before each
--    move, drop the sync triggers (0118 stamp, 0134 and 0138 tombstone, 0158 untombstone,
--    and any other trigger whose function is a sync_* function or writes the sync feed):
--    archived rows must not keep writing to the live sync feed.
do $$
declare
  tables text[] := array[
    'reader_annotations', 'annotation_pins', 'annotation_quotation_types',
    'paper_locus_anchors', 'paper_field_values', 'paper_field_defs', 'paper_tags',
    'paper_relations', 'reading_list_items', 'screening_decisions', 'citation_alert_tracks',
    'library_pins', 'ai_audit_records', 'ai_proposals', 'project_integrations',
    'vault_pages', 'log_entries', 'report_sections', 'tags', 'reading_lists', 'papers'
  ];
  t text;
  g record;
  n integer;
begin
  foreach t in array tables
  loop
    for g in
      select tg.tgname
        from pg_trigger tg
        join pg_class c on c.oid = tg.tgrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_proc p on p.oid = tg.tgfoid
       where n.nspname = 'public' and c.relname = t and not tg.tgisinternal
         and (p.proname like 'sync\_%'
              or p.prosrc ilike '%sync\_tombstones%'
              or p.prosrc ilike '%sync\_seq%')
    loop
      execute format('drop trigger %I on public.%I', g.tgname, t);
    end loop;
    execute format('alter table if exists public.%I set schema legacy_archive', t);
  end loop;

  select count(*) into n
    from pg_trigger tg
    join pg_class c on c.oid = tg.tgrelid
    join pg_namespace ns on ns.oid = c.relnamespace
    join pg_proc p on p.oid = tg.tgfoid
   where ns.nspname = 'legacy_archive' and c.relname = any(tables) and not tg.tgisinternal
     and (p.proname like 'sync\_%'
          or p.prosrc ilike '%sync\_tombstones%'
          or p.prosrc ilike '%sync\_seq%');
  if n > 0 then
    raise exception '0165 refused: % sync trigger(s) still on archived tables', n;
  end if;
end
$$;

-- 5b. No live table may still reference an archived table. Raises on any such foreign
--     key, so an unknown dependency aborts the transaction instead of dangling.
do $$
declare
  n integer;
begin
  select count(*) into n
    from pg_constraint k
    join pg_class r  on r.oid = k.conrelid
    join pg_namespace rn on rn.oid = r.relnamespace
    join pg_class f  on f.oid = k.confrelid
    join pg_namespace fn on fn.oid = f.relnamespace
   where k.contype = 'f'
     and rn.nspname = 'public'
     and fn.nspname = 'legacy_archive';
  if n > 0 then
    raise exception '0165 refused: % live foreign key(s) still reference the archive', n;
  end if;
end
$$;

-- 6. Account deletion. Deletes the kept tables by name, then every archived table that
--    has a user_id, owner_id or author_id column, so archived personal rows go too.
create or replace function public.delete_user_account_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t text;
  stmt text;
  cond text;
begin
  if p_user_id is null then
    raise exception 'user id required';
  end if;

  -- 1. Archived rows first: copied comments and CRDT updates, then the archived tables
  --    children before parents (FK order). Owner-less tables are reached through their
  --    parent row. This runs before the live parents (projects) are deleted below.
  delete from legacy_archive.comments_personal where author_id = p_user_id;
  delete from legacy_archive.crdt_updates_personal u
   where (u.resource_type = 'vault_page' and u.resource_id in (
            select v.id from legacy_archive.vault_pages v where v.user_id = p_user_id))
      or (u.resource_type = 'report_section' and u.resource_id in (
            select r.id from legacy_archive.report_sections r where r.user_id = p_user_id))
      or (u.resource_type = 'log_entry' and u.resource_id in (
            select l.id from legacy_archive.log_entries l where l.user_id = p_user_id));

  foreach t in array array[
    'screening_decisions', 'reading_list_items', 'annotation_pins',
    'annotation_quotation_types', 'paper_locus_anchors', 'paper_field_values',
    'paper_tags', 'paper_relations', 'reader_annotations', 'citation_alert_tracks',
    'ai_audit_records', 'project_integrations', 'library_pins', 'log_entries',
    'vault_pages', 'report_sections', 'paper_field_defs', 'tags', 'ai_proposals',
    'reading_lists', 'papers'
  ]
  loop
    stmt := case t
      when 'screening_decisions' then
        'delete from legacy_archive.screening_decisions where reviewer_id = $1'
      when 'reading_list_items' then
        'delete from legacy_archive.reading_list_items x using legacy_archive.reading_lists p where x.list_id = p.id and p.user_id = $1'
      when 'paper_tags' then
        'delete from legacy_archive.paper_tags x using legacy_archive.papers p where x.paper_id = p.id and p.user_id = $1'
      when 'project_integrations' then
        'delete from legacy_archive.project_integrations x using public.projects p where x.project_id = p.id and p.user_id = $1'
      else null
    end;
    if stmt is null then
      -- A row goes when any of its owner columns names the user.
      select string_agg(format('%I = $1', c.column_name), ' or ') into cond
        from information_schema.columns c
       where c.table_schema = 'legacy_archive' and c.table_name = t
         and c.column_name in ('user_id', 'owner_id', 'author_id');
      if cond is null then
        raise exception 'legacy_archive.% has no owner column and no parent join in delete_user_account_data', t;
      end if;
      stmt := format('delete from legacy_archive.%I where %s', t, cond);
    end if;
    execute stmt using p_user_id;
  end loop;

  -- 2. Live rows.
  delete from comments where author_id = p_user_id;
  delete from shares where owner_id = p_user_id or recipient_id = p_user_id;
  delete from blob_objects where user_id = p_user_id;
  delete from org_invite_codes where org_id in (select id from organizations where owner_id = p_user_id);
  delete from org_memberships where user_id = p_user_id or org_id in (select id from organizations where owner_id = p_user_id);
  delete from organizations where owner_id = p_user_id;
  delete from milestones where user_id = p_user_id;
  delete from overleaf_linked_reports where user_id = p_user_id;
  delete from overleaf_workshop_sessions where user_id = p_user_id;
  delete from overleaf_connections where user_id = p_user_id;
  delete from projects where user_id = p_user_id;
  delete from user_settings where user_id = p_user_id;
end;
$$;

revoke all on function public.delete_user_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_account_data(uuid) to service_role;

-- 7. Nothing in the archive is reachable through the API roles.
revoke all on all tables in schema legacy_archive from public, anon, authenticated;

notify pgrst, 'reload schema';
