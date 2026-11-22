-- HELD. Do not apply, do not run against any database until every item below holds.
--
-- Follow-up to db/held/0165_drop_personal_tables.sql. Moves the tables that
-- 0165 kept live because the relay and the web app still used them, and that RELAY-PORT
-- (branch feat/098-relay-port) removes:
--   user_settings, overleaf_connections, overleaf_linked_reports,
--   overleaf_workshop_sessions, milestones, projects, project_keys,
-- plus the sync tables and functions 0165 kept live (sync_tables, sync_tombstones, the
-- sync_* functions and their triggers on the kept tables).
--
-- PREREQUISITES. Do not promote until all of these hold:
--  * RELAY-PORT (feat/098-relay-port) is merged and released.
--  * 0165 is applied and has run in production for a full release cycle.
--  * The 0.9.7 auto-publish of plan feeds is live, and the sdk/projects route answers 410.
--  * A pg_dump is taken first.
--
-- Step 1 drops the live foreign keys into projects (experiments, lab_snapshots,
-- crdt_updates), because projects moves. Each must exist, or the migration refuses.
-- project_keys moves with projects, so its FK moves too and 0166 drops it.
--
-- Rollback for this file is not written yet. It must re-add the dropped FKs NOT VALID.
--
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then
-- `notify pgrst, 'reload schema';`.

-- 0. Guard, as in 0165: refuse unless every owner of moved rows is exported.
do $$
declare
  t text;
  col text;
  ts text;
  n bigint;
  total bigint := 0;
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'exported_097_at'
  ) then
    raise exception '0167 refused: profiles.exported_097_at is missing. Apply 0164 first.';
  end if;

  foreach t in array array[
    'user_settings', 'overleaf_connections', 'overleaf_linked_reports',
    'overleaf_workshop_sessions', 'milestones', 'projects', 'project_keys'
  ]
  loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;

    select c.column_name into col
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = t
       and c.column_name in ('user_id', 'owner_id', 'author_id')
     order by array_position(array['user_id', 'owner_id', 'author_id'], c.column_name)
     limit 1;
    if col is null then
      continue;
    end if;

    select 'greatest(' || string_agg(quote_ident(c.column_name), ', ') || ')' into ts
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = t
       and c.column_name in ('created_at', 'updated_at');
    if ts is null then
      ts := 'null::timestamptz';
    end if;

    execute format(
      'select count(distinct x.uid) from (
         select %1$I as uid, %2$s as changed from public.%3$I where %1$I is not null
       ) x
       left join public.profiles p on p.user_id = x.uid
       where p.exported_097_at is null or x.changed > p.exported_097_at',
      col, ts, t
    ) into n;
    total := total + n;
  end loop;

  -- Milestone comments: authors not exported, or a comment written after the export.
  select count(distinct c.author_id) into n
    from public.comments c
    left join public.profiles p on p.user_id = c.author_id
   where c.resource_type = 'milestone'
     and c.author_id is not null
     and (p.exported_097_at is null or c.created_at > p.exported_097_at);
  total := total + n;

  if total > 0 then
    raise exception '0167 refused: % owner(s) have rows that are not exported, or changed since the 0.9.7 export.', total;
  end if;
end
$$;

-- 1. Drop the live foreign keys into projects. Each must exist.
do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('experiments', 'experiments_project_id_fkey'),
      ('lab_snapshots', 'lab_snapshots_project_id_fkey'),
      ('crdt_updates', 'crdt_updates_project_id_fkey')
    ) as v(tbl, con)
  loop
    if not exists (
      select 1 from pg_constraint k
      join pg_class r on r.oid = k.conrelid
      join pg_namespace n on n.oid = r.relnamespace
      where n.nspname = 'public' and r.relname = c.tbl
        and k.conname = c.con and k.contype = 'f'
    ) then
      raise exception '0167 refused: foreign key %.% is missing', c.tbl, c.con;
    end if;
    execute format('alter table public.%I drop constraint %I', c.tbl, c.con);
  end loop;
end
$$;

-- 2. Drop every sync trigger that calls a sync function, on any table in any schema
--    (experiments and all remaining sync_tables entries included, not a fixed list).
--    Then the sync tables and functions move. Step 4 checks that no trigger still calls
--    an archived function.
do $$
declare
  r record;
begin
  for r in
    select n.nspname as sch, c.relname as tbl, t.tgname as trg
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal
      and p.proname in (
        'sync_stamp', 'sync_tombstone', 'sync_untombstone', 'sync_tombstones_purge_user'
      )
  loop
    execute format('drop trigger %I on %I.%I', r.trg, r.sch, r.tbl);
  end loop;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array['sync_tables', 'sync_tombstones']
  loop
    execute format('alter table if exists public.%I set schema legacy_archive', t);
  end loop;
end
$$;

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

-- 2c. Milestone comments: copy to the archive (the table 0165 created), then remove them
--     from the live table. Other personal comments were already moved by 0165.
insert into legacy_archive.comments_personal
  overriding system value
  select c.* from public.comments c
  where c.resource_type = 'milestone'
    and not exists (
      select 1 from legacy_archive.comments_personal a where a.id = c.id
    );

delete from public.comments where resource_type = 'milestone';

-- 3. Move the ported tables.
do $$
declare
  t text;
begin
  foreach t in array array[
    'user_settings', 'overleaf_connections', 'overleaf_linked_reports',
    'overleaf_workshop_sessions', 'milestones', 'projects', 'project_keys'
  ]
  loop
    execute format('alter table if exists public.%I set schema legacy_archive', t);
  end loop;
end
$$;

-- 4. No live table may still reference an archived table.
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
    raise exception '0167 refused: % live foreign key(s) still reference the archive', n;
  end if;

  -- No trigger outside the archive may call an archived function.
  select count(*) into n
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace pn on pn.oid = p.pronamespace
   where not t.tgisinternal
     and pn.nspname = 'legacy_archive';
  if n > 0 then
    raise exception '0167 refused: % trigger(s) outside legacy_archive still call an archived function', n;
  end if;
end
$$;

-- 5. Account deletion. The 0165 version deletes milestones, projects, user_settings and
--    overleaf_* by name in public, which stops existing once they move. This version
--    drops those deletes and deletes the moved rows in legacy_archive instead: by owner
--    column (user_id, owner_id or author_id), except project_keys, which has no owner
--    column and goes through its project.
create or replace function public.delete_user_account_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t text;
  stmt text;
  col text;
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

  -- 1. Archived rows, children first (FK order). Owner-less tables are reached through
  --    their parent row, as in 0165. Ported tables are not deleted here (see header above).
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
    'reading_lists', 'papers',
    -- Ported tables, children before parents. projects comes after every table that
    -- references it (project_integrations, project_keys, overleaf_linked_reports, milestones).
    'overleaf_linked_reports', 'overleaf_workshop_sessions', 'overleaf_connections',
    'milestones', 'project_keys', 'projects', 'user_settings',
    -- Sync tombstones have a user_id and no FK to auth.users, so the 0159 purge trigger
    -- (dropped above) no longer deletes them on account removal. Delete them here.
    'sync_tombstones'
  ]
  loop
    -- Skip a table the 0167 move did not archive (absent on some databases, e.g. dev).
    if to_regclass('legacy_archive.' || t) is null then
      continue;
    end if;
    stmt := case t
      when 'screening_decisions' then
        'delete from legacy_archive.screening_decisions where reviewer_id = $1'
      when 'reading_list_items' then
        'delete from legacy_archive.reading_list_items x using legacy_archive.reading_lists p where x.list_id = p.id and p.user_id = $1'
      when 'paper_tags' then
        'delete from legacy_archive.paper_tags x using legacy_archive.papers p where x.paper_id = p.id and p.user_id = $1'
      when 'project_integrations' then
        'delete from legacy_archive.project_integrations x using legacy_archive.projects p where x.project_id = p.id and p.user_id = $1'
      when 'project_keys' then
        'delete from legacy_archive.project_keys x using legacy_archive.projects p where x.project_id = p.id and p.user_id = $1'
      else null
    end;
    if stmt is null then
      select c.column_name into col
        from information_schema.columns c
       where c.table_schema = 'legacy_archive' and c.table_name = t
         and c.column_name in ('user_id', 'owner_id', 'author_id')
       order by array_position(array['user_id', 'owner_id', 'author_id'], c.column_name)
       limit 1;
      if col is null then
        raise exception 'legacy_archive.% has no owner column and no parent join in delete_user_account_data', t;
      end if;
      stmt := format('delete from legacy_archive.%I where %I = $1', t, col);
    end if;
    execute stmt using p_user_id;
  end loop;

end;
$$;

revoke all on function public.delete_user_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_account_data(uuid) to service_role;

revoke all on all tables in schema legacy_archive from public, anon, authenticated;

notify pgrst, 'reload schema';
