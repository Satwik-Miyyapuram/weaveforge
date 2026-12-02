-- Rollback for db/held/0167_archive_ported_tables.sql.
--
-- Run this before db/migrations-rollback/0165_drop_personal_tables.sql, which expects
-- the 0165 tables in the archive. It undoes 0167 in reverse order: restores the
-- milestone comments 0167 moved out, moves the ported tables and the sync tables and
-- functions back to public, re-adds the three project foreign keys 0167 dropped (NOT
-- VALID, so existing rows are not re-checked) and re-creates the sync triggers 0167
-- dropped. Tables 0165 moved (and their triggers) are left to the 0165 rollback.
--
-- Grants (captured from dev `aclexplode(relacl)`, read-only, before 0167): authenticated =
-- select, insert, update, delete; service_role = all (arwdDxt); owner implicit. Captured
-- for user_settings, overleaf_connections, overleaf_linked_reports,
-- overleaf_workshop_sessions, milestones and projects. NOT verified for project_keys:
-- dev has no project_keys table, so its grants are the sibling default above. Confirm
-- with `\dp project_keys` on the target before running. anon gets no CRUD. RLS still
-- decides every row.
--
-- Sync grants: sync_tables and sync_tombstones get authenticated CRUD and service_role all
-- here, matching dev's real grants. The migration files (0118:44 and 0134:32) grant select
-- only, so this is wider than the migrations. Check the target with `\dp sync_tables` and
-- `\dp sync_tombstones` before running.
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then notify pgrst.

-- 1. Milestone comments back to public. 0167 copied them to the archive, then deleted
--    them from public. 0165 left milestone comments live, so none are archived before.
--    Columns are matched by name, so a column added to the live table later cannot shift data.
do $$
declare
  cols text;
begin
  select string_agg(quote_ident(a.column_name), ', ' order by a.ordinal_position) into cols
    from information_schema.columns a
   where a.table_schema = 'legacy_archive' and a.table_name = 'comments_personal';
  execute format(
    'insert into public.comments (%1$s) overriding system value
       select %1$s from legacy_archive.comments_personal a
        where a.resource_type = ''milestone''
          and not exists (select 1 from public.comments c where c.id = a.id)',
    cols
  );
end
$$;
delete from legacy_archive.comments_personal where resource_type = 'milestone';

-- 2. Move the ported tables back to public, then restore their grants (see header).
do $$
declare
  t text;
begin
  foreach t in array array[
    'user_settings', 'overleaf_connections', 'overleaf_linked_reports',
    'overleaf_workshop_sessions', 'milestones', 'projects', 'project_keys'
  ]
  loop
    execute format('alter table if exists legacy_archive.%I set schema public', t);
    if to_regclass('public.' || t) is not null then
      execute format('grant select, insert, update, delete on public.%I to authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
end
$$;

-- 3. Move the sync functions and the sync tables back (0167 step 2 and step 4 moved them).
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'legacy_archive'
      and p.proname in ('sync_stamp', 'sync_prepare', 'sync_changes', 'sync_tombstone', 'sync_untombstone', 'sync_tombstones_purge_user')
  loop
    execute 'alter function ' || r.sig || ' set schema public';
  end loop;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array['sync_tables', 'sync_tombstones']
  loop
    execute format('alter table if exists legacy_archive.%I set schema public', t);
  end loop;
end
$$;

-- 3b. The forward 0167 revoked all on every legacy_archive table, which stripped the sync
--     tables' grants. Restore them as on dev (captured before 0167): authenticated = select,
--     insert, update, delete; service_role = all; no anon.
do $$
declare
  t text;
begin
  foreach t in array array['sync_tables', 'sync_tombstones']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('grant select, insert, update, delete on public.%I to authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
end
$$;

-- 4. Re-add the foreign keys 0167 dropped. NOT VALID: existing rows are not re-checked.
--    Each add is skipped when the constraint already exists, so a rerun after a partial
--    apply does not abort.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'experiments_project_id_fkey') then
    alter table experiments add constraint experiments_project_id_fkey
      foreign key (project_id) references projects(id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'lab_snapshots_project_id_fkey') then
    alter table lab_snapshots add constraint lab_snapshots_project_id_fkey
      foreign key (project_id) references projects(id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'crdt_updates_project_id_fkey') then
    alter table crdt_updates add constraint crdt_updates_project_id_fkey
      foreign key (project_id) references projects(id) on delete cascade not valid;
  end if;
end
$$;

-- 5. Re-create the sync triggers 0167 dropped, on every sync table now in public. The
--    definitions are the same as 0118 (stamp), 0134 (tombstone) and 0158 (untombstone).
--    Tables still in the archive (0165 moved them) get theirs from the 0165 rollback.
do $$
declare
  r record;
begin
  for r in
    select s.table_name as t from sync_tables s
     where to_regclass('public.' || s.table_name) is not null
  loop
    execute format('drop trigger if exists %I on public.%I', r.t || '_sync_stamp', r.t);
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function sync_stamp()',
      r.t || '_sync_stamp', r.t);
    execute format('drop trigger if exists %I on public.%I', r.t || '_sync_tombstone', r.t);
    execute format(
      'create trigger %I after delete on public.%I for each row execute function sync_tombstone()',
      r.t || '_sync_tombstone', r.t);
    execute format('drop trigger if exists %I on public.%I', r.t || '_sync_untombstone', r.t);
    execute format(
      'create trigger %I before insert on public.%I for each row execute function sync_untombstone()',
      r.t || '_sync_untombstone', r.t);
  end loop;
end
$$;

-- 5b. The account purge trigger 0159 put on auth.users.
drop trigger if exists sync_tombstones_purge_user on auth.users;
create trigger sync_tombstones_purge_user
  after delete on auth.users
  for each row execute function sync_tombstones_purge_user();

-- 6. delete_user_account_data as it was in 0165 (held/0165), with its grants. The forward 0167
--    rewrote it to delete only from the archive. With 0165 still applied, the live milestones,
--    overleaf_* and projects/user_settings rows are in public again, so account deletion must
--    reach them. 0165 rollback (run after this one) sets the 0028 version.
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
      -- Every owner column: a row goes if it names the user in any of them.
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

notify pgrst, 'reload schema';
