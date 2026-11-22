-- Rollback for db/held/0165_drop_personal_tables.sql.
--
-- Order: if 0167 was applied, roll back 0167 first, then run this file. 0167 moves
-- the ported tables into the archive, and this file expects them there.
--
-- Moves the archived personal tables back into public, restores the personal comments
-- and crdt_updates rows, the two foreign keys 0165 dropped (NOT VALID, so existing rows
-- are not re-checked), the resource_owner, compact_crdt_log and delete_user_account_data
-- functions as they were before 0165, with their grants. Run only before
-- db/held/0166 has run: once the archive is dropped, this rollback has nothing to move.
--
-- Grants (captured from dev `aclexplode(relacl)` for all 21 tables, read-only, before
-- 0165): authenticated = select, insert, update, delete; service_role = all (arwdDxt);
-- owner = the table owner, implicit. No column-level or sequence ACLs exist on these
-- tables. anon gets no CRUD. RLS still decides every row. 0165 revokes authenticated on
-- all of legacy_archive, so this rollback must grant them back explicitly.
--
-- Reruns: safe. Each step acts only on what is still in the archive.

-- 0. Refuse while 0167 is applied: its tables would stay archived with no rollback path here.
do $$
declare
  t text;
begin
  -- Any of the tables 0167 moves in the archive means 0167 ran, fully or in part.
  foreach t in array array[
    'user_settings', 'overleaf_connections', 'overleaf_linked_reports',
    'overleaf_workshop_sessions', 'milestones', 'projects', 'project_keys',
    'sync_tables', 'sync_tombstones'
  ]
  loop
    if to_regclass('legacy_archive.' || t) is not null then
      raise exception '0165 rollback refused: legacy_archive.% exists. Roll back 0167 first.', t;
    end if;
  end loop;
end
$$;

-- 1. Restore the personal comments and crdt_updates rows, then drop the copies.
-- Each copy is restored only while it exists, so a rerun after a partial apply does not abort.
-- Columns are matched by name, so a column added to the live table later cannot shift data.
do $$
declare
  t text;
  cols text;
begin
  foreach t in array array['comments', 'crdt_updates']
  loop
    if to_regclass('legacy_archive.' || t || '_personal') is not null then
      select string_agg(quote_ident(a.column_name), ', ' order by a.ordinal_position) into cols
        from information_schema.columns a
       where a.table_schema = 'legacy_archive' and a.table_name = t || '_personal';
      execute format(
        'insert into public.%1$I (%2$s) overriding system value
           select %2$s from legacy_archive.%3$I a
            where not exists (select 1 from public.%1$I c where c.id = a.id)',
        t, cols, t || '_personal'
      );
      execute format('drop table legacy_archive.%I', t || '_personal');
    end if;
  end loop;
end
$$;

-- 2. Move the tables back, then restore their grants (see header).
do $$
declare
  t text;
begin
  foreach t in array array[
    'reader_annotations', 'annotation_pins', 'annotation_quotation_types',
    'paper_locus_anchors', 'paper_field_values', 'paper_field_defs', 'paper_tags',
    'paper_relations', 'reading_list_items', 'screening_decisions', 'citation_alert_tracks',
    'library_pins', 'ai_audit_records', 'ai_proposals', 'project_integrations',
    'vault_pages', 'log_entries', 'report_sections', 'tags', 'reading_lists', 'papers'
  ]
  loop
    execute format('alter table if exists legacy_archive.%I set schema public', t);
    if to_regclass('public.' || t) is null then
      raise exception '0165 rollback refused: % is in neither legacy_archive nor public (0166 ran?)', t;
    end if;
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end
$$;

-- 2b. Re-create the sync triggers 0165 dropped. Same definitions as 0118 (stamp),
--     0134 (tombstone) and 0158 (untombstone). Only tables listed in sync_tables had them.
do $$
declare
  r record;
begin
  for r in
    select s.table_name as t from sync_tables s
     where s.table_name in (
       'reader_annotations', 'annotation_pins', 'annotation_quotation_types',
       'paper_locus_anchors', 'paper_field_values', 'paper_field_defs', 'paper_tags',
       'paper_relations', 'reading_list_items', 'screening_decisions', 'citation_alert_tracks',
       'library_pins', 'ai_audit_records', 'ai_proposals', 'project_integrations',
       'vault_pages', 'log_entries', 'report_sections', 'tags', 'reading_lists', 'papers'
     )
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

-- 3. Foreign keys dropped by 0165. NOT VALID: existing rows are not re-checked.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'experiments_related_paper_fkey' and conrelid = 'experiments'::regclass) then
    alter table experiments add constraint experiments_related_paper_fkey
      foreign key (related_paper) references papers(id) on delete set null not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'overleaf_linked_reports_project_id_fkey' and conrelid = 'overleaf_linked_reports'::regclass) then
    alter table overleaf_linked_reports add constraint overleaf_linked_reports_project_id_fkey
      foreign key (project_id) references projects(id) on delete cascade not valid;
  end if;
end
$$;

-- Follow-up (not run here): once the rows are checked clean, validate the two FKs.
-- alter table experiments validate constraint experiments_related_paper_fkey;
-- alter table overleaf_linked_reports validate constraint overleaf_linked_reports_project_id_fkey;

-- 4. resource_owner as it was in 0153.
create or replace function resource_owner(rtype text, rid uuid)
returns uuid language sql stable security definer set search_path = public
as $$
  select case rtype
    when 'milestone'      then (select user_id from milestones      where id = rid)
    when 'experiment'     then (select user_id from experiments     where id = rid)
    when 'report_section' then (select user_id from report_sections where id = rid)
    when 'reading_list'   then (select user_id from reading_lists   where id = rid)
    when 'paper'          then (select user_id from papers          where id = rid)
    when 'vault_page'     then (select user_id from vault_pages     where id = rid)
    when 'log_entry'      then (select user_id from log_entries     where id = rid)
    when 'lab_snapshot'   then (select user_id from lab_snapshots   where id = rid)
  end
$$;

-- 5. compact_crdt_log as it was in 0132, with its grants.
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
declare
  v_table   text;
  v_exists  integer;
  v_upto    bigint;
  v_deleted integer;
begin
  v_table := case p_resource_type
    when 'vault_page'     then 'vault_pages'
    when 'report_section' then 'report_sections'
    when 'log_entry'      then 'log_entries'
    else null
  end;
  if v_table is null then
    raise exception 'Unknown CRDT resource type %.', p_resource_type
      using errcode = '22023';
  end if;

  execute format('select 1 from %I where id = $1', v_table)
  into v_exists
  using p_resource_id;

  if v_exists is null then
    raise exception 'No % row to compact.', p_resource_type
      using errcode = 'P0002';
  end if;

  if not can_edit_resource(p_resource_type, p_resource_id) then
    raise exception 'Not permitted to compact %.', p_resource_type
      using errcode = '42501';
  end if;

  execute format(
    'update %I set snapshot_upto = greatest(coalesce(snapshot_upto, 0), $1) '
    'where id = $2 returning snapshot_upto',
    v_table
  )
  into v_upto
  using p_upto_id, p_resource_id;

  if v_upto is null then
    raise exception 'No % row to compact.', p_resource_type
      using errcode = 'P0002';
  end if;

  delete from public.crdt_updates
   where resource_type = p_resource_type
     and resource_id = p_resource_id
     and id <= v_upto;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.compact_crdt_log(text, uuid, bigint) from public, anon;
grant execute on function public.compact_crdt_log(text, uuid, bigint) to authenticated;

-- 6. delete_user_account_data as it was in 0028, with the 0141 grants (service_role only).
--    On purpose: a rollback restores the pre-0165 state exactly, including that body's
--    gaps (it does not delete papers, reading_lists and the other restored tables).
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
  delete from vault_pages where user_id = p_user_id;
  delete from org_invite_codes where org_id in (select id from organizations where owner_id = p_user_id);
  delete from org_memberships where user_id = p_user_id or org_id in (select id from organizations where owner_id = p_user_id);
  delete from organizations where owner_id = p_user_id;
  delete from projects where user_id = p_user_id;
  delete from user_settings where user_id = p_user_id;
end;
$$;

revoke all on function public.delete_user_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_account_data(uuid) to service_role;

notify pgrst, 'reload schema';
