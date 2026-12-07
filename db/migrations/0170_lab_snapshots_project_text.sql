-- Migration: check-ins (lab_snapshots) key their project by folder name.
--
-- Since 0.9.5 a project is a folder in the user's workspace, and its id is the
-- folder name ("MT Checkin"), not a uuid from the projects table. Sending a
-- check-in wrote that name into lab_snapshots.project_id, a uuid column with a
-- foreign key into projects, so every check-in from a files workspace failed
-- with 22P02 (invalid input syntax for type uuid).
--
-- project_id becomes text and the foreign key into projects goes. Existing
-- uuids are kept as their text form. The column stays not null and indexed.
-- RLS reads user_id only, and nothing else joins on project_id.
--
-- Held 0167 no longer drops lab_snapshots_project_id_fkey, since this removes it.
--
-- Rollback: db/migrations-rollback/0170_lab_snapshots_project_text.sql.

alter table public.lab_snapshots drop constraint if exists lab_snapshots_project_id_fkey;
alter table public.lab_snapshots alter column project_id type text using project_id::text;

notify pgrst, 'reload schema';
