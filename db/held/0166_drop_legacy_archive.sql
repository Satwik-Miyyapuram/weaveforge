-- Held for 1.0.x: the hard drop of the legacy_archive schema.
--
-- Do not promote until 1.0.0 has run in production for a full release cycle and no
-- one has needed a row from the archive. This is the only step that cannot be undone:
-- the personal data is gone for good. Take a pg_dump first (see the 0165 header).
--
-- Drops every plain table, view and function in legacy_archive one at a time, with no
-- CASCADE. If a dependency is missed, or the schema holds any other kind of object, a
-- drop fails and the transaction rolls back.
-- Then re-creates delete_user_account_data without its archive deletes (see below) and drops
-- the 0168 probe legacy_rows_pending_097(), which reads the archive.
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then
-- `notify pgrst, 'reload schema';`.

-- 0. Refuse unless 0165 and 0167 are applied: the drop and the re-created account
-- deletion below assume both archives exist.
do $$
begin
  if to_regclass('legacy_archive.papers') is null then
    raise exception '0166 refused: 0165 is not applied (legacy_archive.papers is missing).';
  end if;
  if to_regclass('legacy_archive.projects') is null then
    raise exception '0166 refused: 0167 is not applied (legacy_archive.projects is missing).';
  end if;
end
$$;

do $$
declare
  r record;
begin
  -- Foreign keys between archive tables go first, so the table drops below need no
  -- CASCADE.
  for r in
    select k.conname, k.conrelid::regclass as tbl
    from pg_constraint k
    join pg_namespace n on n.oid = k.connamespace
    where n.nspname = 'legacy_archive' and k.contype = 'f'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;

  -- A policy can name another archive table, so policies go before the table drops.
  for r in
    select policyname, tablename from pg_policies where schemaname = 'legacy_archive'
  loop
    execute format('drop policy %I on legacy_archive.%I', r.policyname, r.tablename);
  end loop;

  -- Views go before the tables they read, so no drop needs CASCADE.
  for r in
    select c.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'legacy_archive' and c.relkind = 'v'
    order by c.oid desc -- a view made later may read an earlier one
  loop
    execute format('drop view legacy_archive.%I', r.name);
  end loop;

  for r in
    select c.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'legacy_archive' and c.relkind = 'r'
  loop
    execute format('drop table legacy_archive.%I', r.name);
  end loop;

  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'legacy_archive'
  loop
    execute 'drop function ' || r.sig;
  end loop;
end
$$;

drop schema legacy_archive;

-- Account deletion, re-created without the archive. The 0167 version names
-- legacy_archive.comments_personal and legacy_archive.crdt_updates_personal in static
-- SQL, so once the schema is gone every account deletion would raise "relation ... does
-- not exist". This version keeps every live delete of 0167 and drops the archive ones
-- (the archive rows are gone with the schema).
--
-- The marked DECISION BLOCK is a policy choice, pending the user's decision; it follows
-- the DB lane's recommendation (delete) until then. Comments have no foreign key to their
-- resource, so the threads that other people (a supervisor, a collaborator) wrote on the
-- deleted user's experiments and lab check-ins would stay behind as orphans whose
-- resource_owner() is NULL. After 0165 and 0167 those are the only live commentable
-- resources with an owner: 0165 moves the comments on the five personal types into the
-- archive, and 0167 those on milestones. The block deletes every comment, by any author,
-- on them; replies go with their root through comments.parent_id ON DELETE CASCADE. This
-- deletes text the other authors wrote and cannot be undone. To keep the orphaned threads
-- instead, remove only the two marked blocks.
create or replace function public.delete_user_account_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user_id is null then
    raise exception 'user id required';
  end if;

  -- DECISION BLOCK: comments by anyone on the user's own experiments and check-ins.
  -- Runs before any owner row goes, so the ownership join still resolves.
  delete from comments c
   where (c.resource_type = 'experiment' and c.resource_id in (
            select e.id from experiments e where e.user_id = p_user_id))
      or (c.resource_type = 'lab_snapshot' and c.resource_id in (
            select s.id from lab_snapshots s where s.user_id = p_user_id));
  -- END DECISION BLOCK

  -- The CRDT history of the user's own experiments and check-ins, collaborators' edits
  -- included: those resources go with the user (user_id FK to auth.users ON DELETE
  -- CASCADE, once the relay deletes the OCI auth.users mirror through 0169's
  -- delete_auth_user_mirror), but crdt_updates has no FK to the resource and author_id is SET NULL
  -- (0143), so nothing else removes it.
  delete from crdt_updates u
   where (u.resource_type = 'experiment' and u.resource_id in (
            select e.id from experiments e where e.user_id = p_user_id))
      or (u.resource_type = 'lab_snapshot' and u.resource_id in (
            select s.id from lab_snapshots s where s.user_id = p_user_id));

  delete from comments where author_id = p_user_id;
  delete from shares where owner_id = p_user_id or recipient_id = p_user_id;
  delete from blob_objects where user_id = p_user_id;
  delete from org_invite_codes where org_id in (select id from organizations where owner_id = p_user_id);
  delete from org_memberships where user_id = p_user_id or org_id in (select id from organizations where owner_id = p_user_id);
  delete from organizations where owner_id = p_user_id;
end;
$$;

revoke all on function public.delete_user_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_account_data(uuid) to service_role;

-- DECISION BLOCK (one-time sweep, same decision as above): threads already orphaned by
-- account or resource deletions before this file ran. Remove with the block above.
delete from public.comments c
 where (c.resource_type = 'experiment'
        and not exists (select 1 from public.experiments e where e.id = c.resource_id))
    or (c.resource_type = 'lab_snapshot'
        and not exists (select 1 from public.lab_snapshots s where s.id = c.resource_id));
delete from public.crdt_updates u
 where (u.resource_type = 'experiment'
        and not exists (select 1 from public.experiments e where e.id = u.resource_id))
    or (u.resource_type = 'lab_snapshot'
        and not exists (select 1 from public.lab_snapshots s where s.id = u.resource_id));
-- END DECISION BLOCK

-- The 0168 row probe reads legacy_archive; with the archive gone it has nothing left to probe.
drop function if exists public.legacy_rows_pending_097();

-- No function outside the system schemas may still name the dropped schema; plpgsql resolves tables only
-- at call time, so such a function would fail later, not here.
do $$
begin
  if exists (
    select 1 from pg_proc p
    where p.pronamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
      and p.prosrc ilike '%legacy_archive%'
  ) then
    raise exception '0166 refused: a function still names legacy_archive';
  end if;
end
$$;

notify pgrst, 'reload schema';
