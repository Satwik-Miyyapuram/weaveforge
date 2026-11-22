-- Held for 1.0.x: the hard drop of the legacy_archive schema.
--
-- Do not promote until 1.0.0 has run in production for a full release cycle and no
-- one has needed a row from the archive. This is the only step that cannot be undone:
-- the personal data is gone for good. Take a pg_dump first (see the 0165 header).
--
-- Drops every table, view and function in legacy_archive one at a time, with no
-- CASCADE. If a dependency is missed, the drop fails and the transaction rolls back.
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then
-- `notify pgrst, 'reload schema';`.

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

  for r in
    select c.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'legacy_archive' and c.relkind = 'r'
  loop
    execute format('drop table legacy_archive.%I', r.name);
  end loop;

  for r in
    select c.relname as name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'legacy_archive' and c.relkind = 'v'
  loop
    execute format('drop view legacy_archive.%I', r.name);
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

notify pgrst, 'reload schema';
