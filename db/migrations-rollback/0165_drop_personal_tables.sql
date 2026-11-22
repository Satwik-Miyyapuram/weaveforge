-- Rollback for db/migrations/0165_drop_personal_tables.sql.
--
-- Moves the archived personal tables and sync functions back into public, restores
-- the personal comments, the sync triggers, the foreign keys (NOT VALID, so existing
-- rows are not re-checked), the policies and functions rewritten by 0165, and the
-- 0028 delete_user_account_data. Run only before db/held/0166 has run: once the
-- archive is dropped, this rollback has nothing to move back.
--
-- Grants: 0165 revoked the archive from anon and authenticated. The table grants
-- below are the Supabase defaults; RLS still decides every row.

-- 1. Restore the personal comments, then drop the copy.
insert into comments
  select * from legacy_archive.comments_personal a
  where not exists (select 1 from comments c where c.id = a.id);
drop table if exists legacy_archive.comments_personal;

-- 2. Move the tables back, with their policies and foreign keys.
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
    execute format('alter table if exists legacy_archive.%I set schema public', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to anon', t);
  end loop;
end
$$;

-- 3. The sync functions move back before the triggers that call them.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'legacy_archive'
  loop
    execute 'alter function ' || r.sig || ' set schema public';
  end loop;
end
$$;

-- 4. Sync triggers on experiments (0118 stamp, 0134 tombstone/untombstone).
create trigger experiments_sync_stamp
  before insert or update on public.experiments
  for each row execute function sync_stamp();
create trigger experiments_sync_tombstone
  after delete on public.experiments
  for each row execute function sync_tombstone();
create trigger experiments_sync_untombstone
  after insert on public.experiments
  for each row execute function sync_untombstone();

-- 5. Foreign keys dropped by 0165. NOT VALID: existing rows are not re-checked.
alter table experiments add constraint experiments_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;
alter table experiments add constraint experiments_related_paper_fkey
  foreign key (related_paper) references papers(id) on delete set null not valid;
alter table project_keys add constraint project_keys_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;
alter table crdt_updates add constraint crdt_updates_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;
alter table lab_snapshots add constraint lab_snapshots_project_id_fkey
  foreign key (project_id) references projects(id) on delete cascade not valid;

-- 6. Policies as they were before 0165: the project-scope branches come back.
alter policy "project_keys_owner_select" on public.project_keys
  using (
    exists (
      select 1 from public.projects p
      where p.id = project_keys.project_id
        and p.user_id = (select auth.uid())
    )
  );
alter policy "project_keys_owner_write" on public.project_keys
  with check (
    exists (
      select 1 from public.projects p
      where p.id = project_keys.project_id
        and p.user_id = (select auth.uid())
    )
  );

drop policy if exists "key_epochs_owner_all" on public.key_epochs;
create policy "key_epochs_owner_all" on public.key_epochs
  for all
  using (
    (scope = 'user' and scope_id = (select auth.uid()))
    or (scope in ('project', 'project-space-consolidate') and exists (
      select 1 from public.projects p
      where p.id = key_epochs.scope_id
        and p.user_id = (select auth.uid())
    ))
    or (scope = 'resource' and resource_owner(
      split_part(reason, ':', 1),
      scope_id
    ) = (select auth.uid()))
  )
  with check (
    (scope = 'user' and scope_id = (select auth.uid()))
    or (scope in ('project', 'project-space-consolidate') and exists (
      select 1 from public.projects p
      where p.id = key_epochs.scope_id
        and p.user_id = (select auth.uid())
    ))
    or (scope = 'resource' and resource_owner(
      split_part(reason, ':', 1),
      scope_id
    ) = (select auth.uid()))
  );

-- 7. compact_crdt_log as it was in 0132.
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

-- 8. resource_owner as it was in 0153.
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

-- 9. The 0159 trigger on auth.users (its function moved back in step 3).
drop trigger if exists sync_tombstones_purge_user on auth.users;
create trigger sync_tombstones_purge_user
  after delete on auth.users
  for each row execute function sync_tombstones_purge_user();

-- 10. delete_user_account_data as it was in 0028.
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

notify pgrst, 'reload schema';
