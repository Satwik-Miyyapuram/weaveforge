# Database migrations

WeaveForge's data lives in Postgres 16 on the project's OCI server, behind
PostgREST and Realtime (see [`infra/oci/docker-compose.yml`](../infra/oci/docker-compose.yml)).
Supabase is used for sign-in only and stores no WeaveForge data. The schema
began on a Supabase-hosted database and kept its conventions (`auth.uid()`, the `anon` / `authenticated` /
`service_role` roles) when it moved.

| Folder | What it is |
|--------|------------|
| **[`migrations-self-hosted-postgres/`](migrations-self-hosted-postgres/)** | Prerequisites (`0000_self_host_prereqs.sql`, applied **first**) plus self-hosted follow-ups (`0025`–`0030`, applied **last** after the tables and functions exist): auth stub, role grants, realtime broadcast policies, user provisioning, and privileged RPC revokes. |
| **[`migrations/`](migrations/)** | The schema itself, in the order it was built. Applied **second**, in numeric order (`0001` … latest). |

## Applying

Prefer `npm run migrate:schema` (runs [`scripts/apply-migrations-oci.mjs`](../scripts/apply-migrations-oci.mjs)), which applies all three phases in the exact order below and refuses to replay base migrations over a populated database. Manually:

```bash
# 1. Prerequisites (roles and auth/storage/realtime schema stubs)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations-self-hosted-postgres/0000_self_host_prereqs.sql

# 2. Base schema migrations
for f in db/migrations/*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done

# 3. Self-hosted follow-ups (auth stub, grants, realtime policies, RPC revokes)
for f in db/migrations-self-hosted-postgres/*.sql; do
  [ "$f" = "db/migrations-self-hosted-postgres/0000_self_host_prereqs.sql" ] && continue
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
```

The three-phase order matters: `0001_papers.sql` already puts a foreign key on
`auth.users` and an RLS policy on `auth.uid()`, so `0000_self_host_prereqs.sql`
must run first; conversely, `0026_self_host_grants.sql` through
`0030_self_host_privileged_rpc_grants.sql` grant and revoke privileges on tables
and functions created by `db/migrations/`, so they must run last.

Then copy `apps/web/.env.local.example` to `.env.local`: `NEXT_PUBLIC_DATA_URL`
and `NEXT_PUBLIC_REALTIME_URL` point at the server, and the `NEXT_PUBLIC_SUPABASE_*`
keys are the sign-in project's. See [`docs/running/backend.md`](../docs/running/backend.md).

## Why two folders?

- `migrations/` is the portable schema; it would run on any Postgres that has the prerequisites.
- The prerequisites stand in for what a Supabase-hosted database used to provide implicitly; keeping them apart keeps the schema readable.
