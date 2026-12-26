# Rollback scripts

Reversals for migrations, kept here and **never applied automatically**. Most undo
a change to the shape of existing data; the two function removals (`0131`, `0132`)
undo an API instead, and say in their own headers what reverting costs.

They cannot live beside the migrations they undo: `scripts/apply-migrations-oci.mjs`
applies every `.sql` file in `db/migrations/` in sorted order, so a
`…down.sql` dropped in there would run as part of a normal migration — undoing
the migration that had just been applied, in the same pass.

Run one deliberately, against a database you have a backup of:

```bash
node -e "const{Client}=require('pg');const fs=require('fs');(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();await c.query(fs.readFileSync(process.argv[1],'utf8'));await c.end()})()" db/migrations-rollback/0114_experiment_metrics_narrow_rows.sql
```

| Script | Undoes |
|---|---|
| `0114_experiment_metrics_narrow_rows.sql` | Fix A — restores `experiment_metrics` as a table with `id`, `metric text`, `created_at` |
| `0115_experiment_metric_chunks.sql` | Fix B — expands chunks back into rows and drops the chunk table |
| `0116_ai_mcp_relay_retention.sql` | The retention job over `ai_mcp_relay_requests` |
| `0131_metric_activity_rpc.sql` | `latest_metric_activity`, `metric_history` and the activity index — read-only, so lossless |
| `0132_compact_crdt_log_rpc.sql` | `compact_crdt_log` — lossless in data, a regression in behaviour: without it compaction is two calls with no rights check |
| `0141_privileged_rpc_grants.sql` | Server-only RPC revokes, per-caller share-link miss limit, metric name cap — lossless in data, a security regression; also stop applying self-hosted `0030` |
| `0142_project_ownership_policies.sql` | Project, paper and list ownership checks in row policies (0077, 0102–0104, 0107, 0110, 0120) — lossless in data, a security regression |
| `0143_unlink_not_cascade.sql` | Supervisor and CRDT author foreign keys back to cascade (0122) — lossless in data; deleting an account deletes other users' rows again; `crdt_updates.author_id` stays nullable |
| `0144_metric_chunk_fixes.sql` | The 0144 chunk fixes — restores the 0115 removal and rollup and the 0131 activity read; cleared duplicate chunk copies do not come back |
| `local-0020_outbox_row_lookups.sql` | Device database, `db/migrations-local/0020_outbox_row_lookups.sql` — drops the outbox row index, restores the `information_schema` column lookup and the backfill that can queue a row twice |
| `0145_ai_proposal_executing.sql` | AI proposal status check without `executing` (0070) — `executing` rows go back to `pending`; roll the app back too, or approvals fail the check |
| `0146_project_showcase_flag.sql` | The `projects.is_showcase` marker — lossless in data; a showcase reset deletes same-name user projects again |
| `0148_org_policies_drop_admin.sql` | The dead `admin` branch in the two org read policies (0085) — lossless; no role can be `admin` |
| `0149_api_token_touch_hourly.sql` | `resolve_api_token` writing `last_used_at` on every call (0129) — lossless in data, one row write per SDK request again |
| `0150_service_role_sequences.sql` | Default sequence grants to `service_role` — stops granting future sequences by default; existing sequence grants stay |
| `0151_service_role_tables.sql` | Default table grants to `service_role` — stops granting future tables by default; `screening_decisions` grant stays |
| `0161_files_first_server.sql` | The files-first server tables and RPCs — drops `grants`, `shared_docs` and `sdk_inbox` with all their rows |
| `0162_shared_docs_set_updated_at.sql` | `shared_docs` back on its own `shared_docs_touch()` trigger (0161) — lossless; `updated_at` is set the same way |
| `0164_shared_item_snapshot.sql` | Restores `0161` `shared_docs.kind` check (refuses while `kind = 'item'` rows exist) and drops `mark_exported_097()` and its guard trigger; keeps `profiles.exported_097_at` |
| `0165_drop_personal_tables.sql` | Moves the personal tables archived by held `0165` back from `legacy_archive` to `public` and restores personal comments, CRDT rows, FKs and functions (run `0167` rollback first; impossible after `0166`) |
| `0167_archive_ported_tables.sql` | Moves the ported tables and sync tables/functions archived by held `0167` back from `legacy_archive` to `public`, restoring milestone comments, FKs and sync triggers (run before `0165` rollback) |
| `0168_legacy_rows_pending_097.sql` | Drops `legacy_rows_pending_097()` — lossless; do not run while the 0.9.8 web old-user gate is live |
| `0170_lab_snapshots_project_text.sql` | Turns `lab_snapshots.project_id` back into `uuid` with FK to `projects` (refuses while non-UUID folder-name rows exist) |
| `0171_shared_doc_access_search_path.sql` | Reverts `shared_doc_access(text, uuid)` `search_path` from `public, pg_temp` back to `public` — lossless, minor search-path hardening regression |
| `0172_highest_stored_metric_steps.sql` | Drops `highest_stored_metric_steps(uuid[], text[])` — lossless in data; roll back the relay server before running |

This table had drifted three migrations behind the folder — `0116`, `0131` and
`0132` were all absent, and a rollback nobody can find is one nobody runs.

⚠️ `0114` and `0115` restore the *shape*, not the bytes. `0114` mints fresh `id`
values and sets `created_at` to `now()`, because the originals were deleted on
purpose — that was the point of the migration. Rows deduplicated by `0114` do not
come back either; they were exact copies.
