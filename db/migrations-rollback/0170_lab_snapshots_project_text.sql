-- Rollback for db/migrations/0170_lab_snapshots_project_text.sql.
--
-- Turns project_id back into a uuid and re-adds the foreign key into projects
-- NOT VALID (existing rows are not re-checked). Refuses while any row holds a
-- folder name, because those rows cannot become uuids; delete or export them first.

do $$
begin
  if exists (
    select 1 from public.lab_snapshots
    where project_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception '0170 rollback refused: lab_snapshots has project_id values that are not uuids';
  end if;
end
$$;

alter table public.lab_snapshots alter column project_id type uuid using project_id::uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'lab_snapshots_project_id_fkey') then
    alter table public.lab_snapshots add constraint lab_snapshots_project_id_fkey
      foreign key (project_id) references public.projects(id) on delete cascade not valid;
  end if;
end
$$;

notify pgrst, 'reload schema';
