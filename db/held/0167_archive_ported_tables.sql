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
-- Step 1 drops the live foreign keys into projects (experiments, crdt_updates),
-- because projects moves. Each must exist, or the migration refuses. 0170 already
-- dropped the lab_snapshots one (check-ins key projects by folder name).
-- project_keys moves with projects, so its FK moves too and 0166 drops it.
--
-- Rollback: db/migrations-rollback/0167_archive_ported_tables.sql (re-adds the dropped FKs
-- NOT VALID).
--
-- Run as one transaction (psql -1 -v ON_ERROR_STOP=1), then
-- `notify pgrst, 'reload schema';`.

-- 0. Guard, as in 0165: refuse unless every owner of moved rows is exported.
do $$
declare
  tables text[] := array[
    'user_settings', 'overleaf_connections', 'overleaf_linked_reports',
    'overleaf_workshop_sessions', 'milestones', 'projects', 'project_keys'
  ];
  t text;
  cols text[];
  ts text;
  src text;
  nullsql text;
  n bigint;
  total bigint := 0;
  oids oid[];
  deps text;
begin
  -- psql -1 sends BEGIN first, so a statement inside it starts after its transaction.
  if transaction_timestamp() = statement_timestamp() then
    raise exception '0167 refused: run it inside one transaction (psql -1), so the guard''s locks hold until the move.';
  end if;

  -- 0167 builds on the 0165 archive (comments_personal, the archived papers and projects
  -- children) and replaces its account-deletion body.
  if to_regclass('legacy_archive.papers') is null
     or to_regclass('legacy_archive.comments_personal') is null then
    raise exception '0167 refused: 0165 is not applied (legacy_archive.papers or comments_personal is missing). Apply 0165 first.';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'exported_097_at'
  ) then
    raise exception '0167 refused: profiles.exported_097_at is missing. Apply 0164 first.';
  end if;

  -- Hold every source table until commit: no write can slip in after the checks below.
  foreach t in array tables
  loop
    if to_regclass('public.' || t) is not null then
      execute format('lock table public.%I in access exclusive mode', t);
    end if;
  end loop;
  lock table public.comments in exclusive mode;

  -- A live view or a policy on a live table that reads a moved table would keep
  -- reading it by OID after the move, as its owner, past the revoke on legacy_archive.
  -- Objects already in legacy_archive (0165's policies on archived tables) are not live.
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
         and v.relnamespace <> 'legacy_archive'::regnamespace
      union all
      select 'policy ' || pol.polname || ' on ' || pol.polrelid::regclass::text
        from pg_depend d
        join pg_policy pol on pol.oid = d.objid
        join pg_class pc on pc.oid = pol.polrelid
       where d.classid = 'pg_policy'::regclass and d.refclassid = 'pg_class'::regclass
         and d.refobjid = any(oids) and pol.polrelid <> all(oids)
         and pc.relnamespace <> 'legacy_archive'::regnamespace
    ) s;
  if deps is not null then
    raise exception '0167 refused: live objects still read moved tables: %', deps;
  end if;

  foreach t in array tables
  loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    if to_regclass('legacy_archive.' || t) is not null then
      raise exception '0167 refused: % is in both public and legacy_archive', t;
    end if;

    -- (uid, changed) rows for this table. project_keys has no owner column and takes the
    -- owner from its project; the left join keeps an orphan key as a row with no owner.
    src := case t
      when 'project_keys' then
        'select p.user_id as uid, greatest(p.created_at, x.created_at) as changed
           from public.project_keys x left join public.projects p on p.id = x.project_id'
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
        raise exception '0167 refused: public.% has no owner column and no parent join in the guard', t;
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
      raise exception '0167 refused: public.% has % row(s) with no owner, so no one can export them', t, n;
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
  end loop;

  -- Milestone comments with no author: no one can export them.
  select count(*) into n
    from public.comments c
   where c.resource_type = 'milestone' and c.author_id is null;
  if n > 0 then
    raise exception '0167 refused: % milestone comment(s) have no author, so no one can export them', n;
  end if;

  -- Milestone comments: authors not exported, or a comment written after the export.
  select count(distinct c.author_id) into n
    from public.comments c
    left join public.profiles p on p.user_id = c.author_id
   where c.resource_type = 'milestone'
     and c.author_id is not null
     and (p.exported_097_at is null
          or greatest(c.created_at, coalesce(c.resolved_at, c.created_at)) > p.exported_097_at);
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
  cond text;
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

end;
$$;

revoke all on function public.delete_user_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_account_data(uuid) to service_role;

revoke all on all tables in schema legacy_archive from public, anon, authenticated;

notify pgrst, 'reload schema';
