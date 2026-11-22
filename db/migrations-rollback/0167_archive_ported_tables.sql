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
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then notify pgrst.

-- 1. Milestone comments back to public. 0167 copied them to the archive, then deleted
--    them from public. 0165 left milestone comments live, so none are archived before.
insert into comments
  overriding system value
  select a.* from legacy_archive.comments_personal a
  where a.resource_type = 'milestone'
    and not exists (select 1 from comments c where c.id = a.id);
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

-- 4. Re-add the foreign keys 0167 dropped. NOT VALID: existing rows are not re-checked.
alter table experiments add constraint experiments_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;
alter table lab_snapshots add constraint lab_snapshots_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;
alter table crdt_updates add constraint crdt_updates_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;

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

notify pgrst, 'reload schema';
