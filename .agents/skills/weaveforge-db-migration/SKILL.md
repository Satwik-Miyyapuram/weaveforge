---
name: weaveforge-db-migration
description: >-
  Guides database schema inspection, authoring SQL migrations in db/migrations/,
  and safely applying migrations to WeaveForge's self-hosted OCI Postgres
  database. Use whenever asked about database tables, RPCs, schema status, or
  SQL migrations.
---

# WeaveForge Database Migration Workflow

## Critical invariant: OCI Postgres, not Supabase

All tables, RPCs, and files live in self-hosted Postgres on the OCI server (`infra/oci/docker-compose.yml`, container `weaveforge-postgres`, behind PostgREST at `api.weaveforge.org`). `supabase/` is for **sign-in only**; its schema stops at `0111`.

- **Never** call a Supabase MCP/connector (`apply_migration`, `execute_sql`, `list_migrations`, `list_tables`, etc.) to read schema, check applied migrations, or apply migrations.
- Author and inspect migrations under `db/migrations/` (see `db/migrations/README.md`).

## Steps

1. Read `db/migrations/README.md` for numbering, conventions, and rollback expectations.
2. Write the migration file under `db/migrations/`.
3. Validate OCI infra config locally:
   ```bash
   npm run check:oci-infra
   ```
4. **Stop and ask the user for explicit approval** before applying any migration to production (every time).
5. After approval, pipe the SQL file over `ssh` on **stdin** (inline quoting through `ssh` and `sh` breaks):
   ```bash
   ssh <host> 'docker exec -i weaveforge-postgres sh -c "psql -1 -v ON_ERROR_STOP=1 -U \${POSTGRES_USER} -d \${POSTGRES_DB}"' < db/migrations/<file>.sql
   ```
6. Reload PostgREST's schema cache:
   ```bash
   ssh <host> 'docker exec -i weaveforge-postgres sh -c "psql -v ON_ERROR_STOP=1 -U \${POSTGRES_USER} -d \${POSTGRES_DB}"' <<< "notify pgrst, 'reload schema';"
   ```
7. Confirm the command exited `0` with no errors and record the verification output.
