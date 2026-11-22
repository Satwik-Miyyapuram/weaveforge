-- Held migration: legacy_rows_pending_097(), the row probe for the 0.9.8 web old-user gate.
--
-- Returns true when the caller has not marked the 0.9.7 export (profiles.exported_097_at is
-- null; a caller with no profile row counts as unexported) AND owns at least one row in one
-- of the 21 personal tables that 0165 archives. Every owner filter binds auth.uid() only, so
-- another user's rows are never read. A null caller (auth.uid() is null) returns false.
--
-- Apply order: the 0.9.8 web old-user gate must use legacy_rows_pending_097() BEFORE 0165 is
-- applied. After 0165 the rows sit in legacy_archive, and the gate falls back to this RPC
-- when the tables are archived. The RPC is safe on either side of 0165: each table is looked
-- up in public first and then in legacy_archive. It never raises for a missing schema.
--
-- Return values: true or false for a known caller. NULL (never false) when the 0164 column is
-- missing, or when any of the 21 tables, a parent table or an owner column is missing from both
-- schemas. The web gate must treat anything other than a boolean as blocked (fail closed).
--
-- Depends on 0164 (profiles.exported_097_at). Rollback: db/migrations-rollback/0168_legacy_rows_pending_097.sql.
--
-- TODO(install-097-web-port): wire the web gate to this RPC once the branches stack. No web code lives here.

create or replace function public.legacy_rows_pending_097()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  t text;
  sch text;
  pt text;
  pc text;
  psch text;
  col text;
  stmt text;
  hit boolean;
  unexported boolean;
begin
  if uid is null then
    return false;
  end if;

  -- No 0164 column means no export marker to read. NULL, not false: the web gate fails closed on NULL.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'exported_097_at'
  ) then
    return null;
  end if;

  -- Dynamic SQL: a static reference would fail to resolve on a database without 0164.
  execute 'select coalesce((select p.exported_097_at is null from public.profiles p where p.user_id = $1), true)'
    into unexported using uid;
  if not unexported then
    return false;
  end if;

  foreach t in array array[
    'reader_annotations', 'annotation_pins', 'annotation_quotation_types',
    'paper_locus_anchors', 'paper_field_values', 'paper_field_defs', 'paper_tags',
    'paper_relations', 'reading_list_items', 'screening_decisions', 'citation_alert_tracks',
    'library_pins', 'ai_audit_records', 'ai_proposals', 'project_integrations',
    'vault_pages', 'log_entries', 'report_sections', 'tags', 'reading_lists', 'papers'
  ]
  loop
    sch := case when to_regclass(format('public.%I', t)) is not null then 'public' else 'legacy_archive' end;
    -- Missing from both schemas is unexpected: NULL, never a silent skip (an undercount would read as allow).
    if to_regclass(format('%I.%I', sch, t)) is null then
      return null;
    end if;

    if t = 'screening_decisions' then
      stmt := format('select exists (select 1 from %I.%I x where x.reviewer_id = $1)', sch, t);
    elsif t in ('reading_list_items', 'paper_tags', 'project_integrations') then
      -- Owner-less: the owner is the parent row's user_id.
      pt := case t when 'reading_list_items' then 'reading_lists'
                   when 'paper_tags' then 'papers' else 'projects' end;
      pc := case t when 'reading_list_items' then 'list_id'
                   when 'paper_tags' then 'paper_id' else 'project_id' end;
      psch := case when to_regclass(format('public.%I', pt)) is not null then 'public' else 'legacy_archive' end;
      if to_regclass(format('%I.%I', psch, pt)) is null then
        return null;
      end if;
      stmt := format(
        'select exists (select 1 from %I.%I x join %I.%I p on p.id = x.%I where p.user_id = $1)',
        sch, t, psch, pt, pc);
    else
      select c.column_name into col
        from information_schema.columns c
       where c.table_schema = sch and c.table_name = t
         and c.column_name in ('user_id', 'owner_id', 'author_id')
       order by array_position(array['user_id', 'owner_id', 'author_id'], c.column_name)
       limit 1;
      -- 0165 refuses to move a table with no owner column and no parent join, so a miss means drift: NULL.
      if col is null then
        return null;
      end if;
      stmt := format('select exists (select 1 from %I.%I where %I = $1)', sch, t, col);
    end if;

    execute stmt into hit using uid;
    if hit then
      return true;
    end if;
  end loop;

  return false;
end
$$;

revoke all on function public.legacy_rows_pending_097() from public, anon;
grant execute on function public.legacy_rows_pending_097() to authenticated;

notify pgrst, 'reload schema';
