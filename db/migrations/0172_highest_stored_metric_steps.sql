-- Migration: return the highest stored step per requested (experiment_id, metric)
-- pair directly from Postgres, without downloading metric history.
--
-- SDK metric ingest (`apps/relay/server/src/sdk_metrics.rs`) needs the highest
-- previously stored step for each series in an incoming batch so it can plan
-- octave downsampling and detect superseded off-grid tips. Querying the
-- `experiment_metrics` view over PostgREST with `in.(...)` downloaded every
-- historical point for the Cartesian product `exp_ids × metrics` — failing with
-- HTTP 500 once a run passed the 32 MiB reply cap, spiking relay memory, and
-- silently dropping lower-step series under `PGRST_DB_MAX_ROWS`.
--
-- This RPC computes `max(step)` per exact `(p_experiment_ids[i], p_metrics[i])`
-- pair across both `experiment_metric_points` (via its `(experiment_id,
-- metric_id, step)` primary key) and `experiment_metric_chunks` (via its
-- `(experiment_id, metric_id, chunk_no)` primary key), returning at most one
-- row per requested pair. Series with no stored points are omitted.
--
-- `SECURITY INVOKER` so row-level security on `experiment_metric_points`,
-- `experiment_metric_chunks`, and `experiment_metric_names` applies to the
-- caller.
--
-- Rollback: db/migrations-rollback/0172_highest_stored_metric_steps.sql.
-- Re-runnable: `create or replace` plus idempotent grants.

create or replace function public.highest_stored_metric_steps(
  p_experiment_ids uuid[],
  p_metrics text[]
)
returns table (experiment_id uuid, metric text, max_step integer)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with requested as (
    select distinct req.experiment_id, req.metric
      from unnest(p_experiment_ids, p_metrics) as req(experiment_id, metric)
     where req.experiment_id is not null
       and req.metric is not null
  ),
  resolved as (
    select r.experiment_id, r.metric, n.id as metric_id
      from requested r
      join public.experiment_metric_names n on n.name = r.metric
  ),
  bounds as (
    select s.experiment_id,
           s.metric,
           greatest(
             (
               select max(p.step)
                 from public.experiment_metric_points p
                where p.experiment_id = s.experiment_id
                  and p.metric_id = s.metric_id
             ),
             (
               select max(u.step)
                 from public.experiment_metric_chunks c
                 cross join lateral unnest(c.steps) as u(step)
                where c.experiment_id = s.experiment_id
                  and c.metric_id = s.metric_id
             )
           ) as max_step
      from resolved s
  )
  select b.experiment_id, b.metric, b.max_step
    from bounds b
   where b.max_step is not null;
$$;

comment on function public.highest_stored_metric_steps(uuid[], text[]) is
  'Returns the highest stored step per exact (experiment_id, metric) pair across points and chunks under caller RLS.';

revoke all on function public.highest_stored_metric_steps(uuid[], text[]) from public;
revoke all on function public.highest_stored_metric_steps(uuid[], text[]) from anon;
grant execute on function public.highest_stored_metric_steps(uuid[], text[]) to authenticated, service_role;

notify pgrst, 'reload schema';
