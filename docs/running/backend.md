# Backend & hosting

WeaveForge separates **domain logic** (`@weaveforge/core`) from **persistence, auth, and blob storage**. The web app selects a backend provider at deploy time — same pattern as [integrations](../using/integrations.md).

WeaveForge's data is **self-hosted**: Postgres 16 + PostgREST + Realtime on an OCI VM, with
**MinIO** for files, all behind Caddy at `api.weaveforge.org`. Supabase is used for **sign-in only**:
Supabase Auth issues the session tokens, and the stack verifies them with the shared JWT secret. No
table data or files are stored at Supabase. [`infra/oci/docker-compose.yml`](../../infra/oci/docker-compose.yml) is the
whole data plane, and [`docs/running/oracle-shift.md`](oracle-shift.md) is how it was moved there.

The same migrations would run on any Postgres that PostgREST can front. Other targets that fit the
same seams:

- **Postgres + your own auth** (Neon, RDS, another VM, …)
- **Cloudflare** (Workers/Pages + Hyperdrive or D1 + R2 + Access)

Repository interfaces in `@weaveforge/core` are the swap boundary — not PostgREST query builders.

---

## Production hostnames

Four names, one job each. Anything that talks to the data API has to be on the
list the API allows, so the split is not cosmetic — a page served from the wrong
host gets a CORS rejection, which the browser reports as `TypeError: Failed to
fetch`, indistinguishable from a dead network.

| Host | Serves | Deployed from |
|---|---|---|
| `app.weaveforge.org` | the web app (and the Android/iOS shells load this host) | `apps/web` on Vercel |
| `www.weaveforge.org` | the pitch site; old `/docs/*` pages redirect to the help site | `apps/pitch` on GitHub Pages (`apps/pitch/public/CNAME`) |
| `docs.weaveforge.org` | the help site; `www.weaveforge.org/docs/*` redirects here | the OCI server |
| `api.weaveforge.org` | PostgREST data + realtime | the self-hosted box — [oracle-shift-guide](oracle-shift.md) |

`CORS_ALLOWED_ORIGINS` on the API box must list `https://app.weaveforge.org`,
`https://app.localhost` (Tauri desktop on Windows), and `app://localhost`
(Tauri desktop on macOS/Linux) — the Caddyfile's allowlist
(`infra/oci/Caddyfile`) includes them alongside the legacy origin.
Without the desktop origins the app can still work on this computer, but every
sign-in or sync attempt from it dies as "Could not reach api.weaveforge.org".
Preview deployments (`*.vercel.app`) are deliberately not on it: they would be
new origins on every deploy. Test previews against a local API, or add the one
preview host you need for as long as you need it.

---

## Architecture

```
packages/core/                    apps/web/src/
├── features/*/domain/            ├── backend/            ← Postgres repos, auth
│   IPaperRepository, …           │   config.ts           ← NEXT_PUBLIC_BACKEND_PROVIDER
├── storage/                      │   wire-backend.ts
│   IBlobStore                    ├── storage/            ← blobs (separate layer)
├── backend/                      │   config.ts           ← BLOB_PROVIDER, R2, tiering
│   IAuthService                  │   wire-storage.ts
│   ICurrentUserProvider          │   providers/supabase|s3|tiered/
│   IAccountProvisioner           └── integrations/       ← Zotero, GitLab, …
```

**Flow**

1. `readBackendConfig()` + `readStorageConfig()` read env.
2. `wireBackend()` constructs repositories and auth; calls `wireStorage()` for blobs.
3. `bootstrap.ts` wires use-cases + facades.
4. Feature UI calls **facades only** — never Supabase SDK or storage SDK.

### What is already abstracted (~80%)

| Layer | Port | Adapter |
|-------|------|------------------|
| All entities | `IPaperRepository`, `IProjectRepository`, … (16+ in core) | `Postgrest*Repository` |
| Auth (browser) | `IAuthService` | `SupabaseAuthService` |
| Session (repos) | `ICurrentUserProvider` | `SupabaseSessionProvider` |
| Create member | `IAccountProvisioner` | `HttpAccountProvisioner` → relay `POST /api/admin/create-user` |
| Images | `IBlobStore` → `PaperImageStore` | `wireStorage()` → `SupabaseBlobStore` (see [`storage/`](storage/README.md)) |

### What stays Postgres-specific (for now)

- SQL migrations in `db/migrations/` — `auth.uid()`, RLS policies, `SECURITY DEFINER` helpers
- The `Postgrest*` adapters use supabase-js as their PostgREST client and speak PostgREST (`.from().select().eq()`) to the OCI server

A **postgres** provider reuses the same schema and reimplements adapters with `pg` or an HTTP API — no use-case changes.

---

## Configuration

```ini
# Data and realtime: the OCI server
NEXT_PUBLIC_DATA_URL=https://api.weaveforge.org
NEXT_PUBLIC_REALTIME_URL=https://api.weaveforge.org
NEXT_PUBLIC_BLOB_PROVIDER=tiered
BLOB_PROVIDER=tiered

# Backend provider — leave the default.
NEXT_PUBLIC_BACKEND_PROVIDER=postgrest         # postgrest | postgres

# Sign-in (Supabase Auth)
NEXT_PUBLIC_SUPABASE_URL=https://xxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...
SUPABASE_SERVICE_ROLE_KEY=eyJ...               # server only — account creation, API and MCP tokens
SUPABASE_JWT_SECRET=<jwt secret>               # server only — mints sessions for API and MCP tokens

# Postgres (when provider = postgres — server-side blob registry)
DATABASE_URL=postgres://user:pass@host:5432/thesis

# Bug reports filed from the app's error screen (optional)
GITHUB_ISSUES_TOKEN=github_pat_...              # server only — fine-grained, issues: write
GITHUB_ISSUES_REPO=Satwik-Miyyapuram/weaveforge # optional; defaults to this repository
```

Without those two server-only values the app still signs people in, but the
settings panels that issue SDK API tokens and MCP relay tokens answer 503:
the token service has nothing to sign with. The JWT secret is the same one
PostgREST is given in [the shift guide](oracle-shift.md).

Without `GITHUB_ISSUES_TOKEN` the report panel falls back to GitHub's own
new-issue form, prefilled with the same report; the reader submits it from their
own account. A report is never silently dropped.

**Where `GITHUB_ISSUES_TOKEN` goes:** `POST /api/report-issue` is served by the
Rust relay (`weaveforge-relay`, `apps/relay/server/src/report_issue.rs`) running
on the **OCI box** (`infra/oci/docker-compose.yml` passes `GITHUB_ISSUES_TOKEN`
and `GITHUB_ISSUES_REPO` to `weaveforge-relay`). `apps/web` is a static export
and does not host `/api/*` server routes.

| Context | Where to set it |
|---|---|
| Production (OCI) | `infra/oci/.env` on the OCI host (`GITHUB_ISSUES_TOKEN`, optionally `GITHUB_ISSUES_REPO`), then recreate `weaveforge-relay` with `docker compose --profile relay up -d`. |
| Local relay dev | Environment of `apps/relay/server` when running the relay locally. |
| Browser / Desktop client | **Nothing** — clients post to `NEXT_PUBLIC_RELAY_URL/api/report-issue`; if the relay returns unavailable or unconfigured, the report panel falls back to GitHub's prefilled new-issue form. |

The token is a fine-grained PAT with `issues: write` on one repository. When it is
set, the app files an issue containing what the reader saw, what they added, and
the recent `console.error`/`console.warn` lines plus any uncaught error or
rejection, **redacted** for tokens, credentials, emails, account names in paths and
long opaque blobs. No account identity is attached, and the reader previews the
whole payload before sending. It is the only credential in this app that can write
anywhere.

`NEXT_PUBLIC_BACKEND_PROVIDER=postgres` requires `DATABASE_URL` and selects the **server-side blob registry** — see [`docs/running/postgres-provider.md`](postgres-provider.md). Leave the default, `postgrest`.

It is **not** the self-hosting switch, and setting it in a deployed app breaks the browser bundle: the client repositories reach the database over HTTP through PostgREST, which a Postgres connection string cannot replace. To move a deployed app onto your own database, set `NEXT_PUBLIC_DATA_URL` — [`docs/running/oracle-shift.md`](oracle-shift.md).

---

## Relay API routes

The relay (`apps/relay`, axum) serves the routes the Next app used to serve.
Caddy sends `/relay/*` to it and strips the prefix, so the public URL is
`/relay` plus the path below. Routes are defined in
`apps/relay/server/src/routes.rs`; each handler module names its own source in
its header.

The web app finds the relay through `NEXT_PUBLIC_RELAY_URL`, read at build time.
Set it wherever `apps/web` is built, for example
`NEXT_PUBLIC_RELAY_URL=https://api.weaveforge.org/relay`. Without it the app
calls `/api/...` on its own origin, where a web build has no routes, so
Settings, the PDF reader, Overleaf and MCP access all get 404. The desktop build
also sets `NEXT_PUBLIC_RELAY_URL` (see `.github/workflows/release-desktop.yml`
and `.github/workflows/ci.yml`) for online features such as shared workspaces,
collaboration, Overleaf, and issue reporting, while local-first workspace routes
talk to the desktop shell's loopback HTTP server.

| Path | Method | What it does |
|---|---|---|
| `/healthz` | GET | Liveness check; returns `ok`. |
| `/api/pdf-proxy` | GET | Fetches an allowed PDF for the reader. |
| `/api/html-proxy` | GET | Fetches a web page for the reader; sends the final URL in `x-final-url`. |
| `/api/semantic-scholar/{path}` | GET, POST | Forwards a Semantic Scholar call; uses the caller's `x-api-key`. |
| `/api/arxiv` | GET | Proxies arXiv; cached for 600 s, shared cache 3600 s. |
| `/api/fetch-url` | GET | Fetches a pasted link's image or title. |
| `/api/url-meta` | GET | Paper metadata: arXiv, then Crossref, then a guarded page fetch. |
| `/api/report-issue` | POST | Files an error report as a GitHub issue. |
| `/api/plan/feed/{token}/{file}` | GET | Serves `deadlines.ics` or `widget.json` for a plan feed token. |
| `/api/plan/feed/publish` | POST | Publishes or updates a file-backed plan feed snapshot. |
| `/api/sdk/whoami` | GET | Returns the account behind an SDK bearer token. |
| `/api/sdk/experiments` | GET, POST, DELETE | Lists, creates or deletes experiments. |
| `/api/sdk/metrics` | POST, DELETE | Stores a batch of metric points; `DELETE` drops one run's curves. |
| `/api/sdk/artifacts` | POST | Uploads an experiment artifact. |
| `/api/sdk/inbox` | GET | Lists queued SDK experiment/metric/artifact rows for desktop drain. |
| `/api/sdk/inbox/ack` | POST | Acknowledges drained SDK inbox rows. |
| `/api/org/codes` | GET, POST | Looks up a join code (`?code=`); makes a new invite code for a role. |
| `/api/org/create` | POST | Creates a lab owned by the caller. |
| `/api/org/join` | POST | Joins a lab with its invite code. |
| `/api/org/leave` | POST | Leaves a lab. |
| `/api/org/switch` | POST | Makes a lab the caller's active lab. |
| `/api/org/standalone` | POST | Finishes onboarding as the caller, not the admin. |
| `/api/org/memberships` | GET | Lists the labs the caller is in. |
| `/api/org/mine` | GET | Lists the labs the caller owns. |
| `/api/blobs/content` | GET | Reads a tiered blob (signed view token). |
| `/api/blobs/remove` | POST | Removes a blob. |
| `/api/blobs/signed-urls` | POST | Creates signed view URLs for blobs. |
| `/api/blobs/upload` | POST | Uploads a blob (larger body limit). |
| `/api/settings/api-tokens` | GET, POST, DELETE | Lists, issues or revokes SDK API tokens. |
| `/api/settings/mcp-tokens` | GET, POST, DELETE | Lists, issues or revokes MCP tokens. |
| `/api/account/delete-user` | POST | Deletes the caller's account after the emailed code is confirmed. |
| `/api/account/delete-user/otp` | POST | Emails the one-time code for account deletion. |
| `/api/admin/create-user` | POST | Creates a lower-rank member account under the caller. |
| `/api/overleaf/workshop/session` | POST, DELETE | Stores (sealed) or forgets an Overleaf session cookie (24h). |
| `/api/overleaf/workshop/projects` | POST | Lists the caller's Overleaf projects. |
| `/api/overleaf/workshop/compile` | POST | Compiles an Overleaf project with a stored session. |
| `/api/overleaf/workshop/pdf` | POST | Compiles and returns `output.pdf`. |
| `/api/integrations/zotero/collections` | POST | Lists a Zotero library's collections. |
| `/api/github/device/code` | POST | Starts GitHub OAuth device flow for workspace Git sync. |
| `/api/github/device/token` | POST | Polls GitHub OAuth device flow token. |
| `/api/github/token/refresh` | POST | Refreshes a GitHub OAuth token. |
| `/api/mcp` | GET, POST | MCP pairing notice. |
| `/api/mcp/relay` | GET, POST, PATCH | Legacy MCP request queue. |
| `/api/mcp/relay/browser` | GET | Legacy browser side of the MCP relay queue. |
| `/collab/ws/{item_id}` | GET (WebSocket) | Live Yjs co-editing room for a shared document. |
| `/shared-docs/*`, `/grants*`, `/links/redeem` | GET, POST, PATCH, DELETE | Shared-copy management, member grants, and view-link redemption (collab router). |

**Retired routes (`410 Gone`):** `/api/sdk/projects`, `/api/settings/credentials`,
`/api/overleaf/connections`, `/api/overleaf/reports`, and
`/api/overleaf/reports/{id}/content` are retired in `RETIRED_PATHS` and answer
`410 Gone` on all methods.

Most routes need a signed-in session or an SDK/MCP bearer token. The response
codes and error bodies are the handlers' own; see the module named in each
handler's header.

---

## Replacing PostgREST or sign-in (a `postgres` provider)

**Goal:** Keep the same schema and RLS model; replace Supabase Auth/PostgREST with your stack.

### Steps to add a `postgres` provider

1. **Host Postgres** — apply all files in `db/migrations/` (they are plain PostgreSQL; `auth.users` becomes your identity table or you add a `users` table and adjust RLS).

2. **Auth** — implement `IAuthService` + `ICurrentUserProvider`:
   - Issue JWTs with `sub` = user uuid.
   - Set `request.jwt.claim.sub` per connection (or replace `auth.uid()` with `current_setting('app.user_id')` in a migration fork).

3. **Repositories** — copy a `Postgrest*Repository` → `Postgres*Repository` using `pg` / Drizzle / Kysely. Same tables, same columns; enforce `project_id` filters in app code if you drop RLS.

4. **Blob store** — implement `IBlobStore` under `apps/web/src/storage/providers/` (S3/R2, tiered). Wired via `wireStorage()`, not `wire-backend.ts` directly.

5. **Member accounts** — the relay's `POST /api/admin/create-user` creates the account and its `profiles` row; the browser reaches it through `IAccountProvisioner`. A new backend serves that route.

6. **Wire** — add `case "postgres":` in `wire-backend.ts`; blob adapter in `wire-storage.ts`.

7. **Deploy** — set `NEXT_PUBLIC_BACKEND_PROVIDER=postgres` and `DATABASE_URL` for **server-side** code. The browser needs a data API of its own; see [`oracle-shift-guide.md`](oracle-shift.md).

### Oracle Cloud free tier (sketch)

| Component | Suggestion |
|-----------|------------|
| Compute | ARM VM (Always Free) — Docker Compose |
| Database | Postgres 16 on VM or Oracle Autonomous (paid) |
| Object storage | OCI Object Storage — `IBlobStore` |
| TLS | Caddy / nginx reverse proxy |
| App | `next build` + `next start` on VM, or container |

Auth: self-hosted [Keycloak](https://www.keycloak.org/), [Authentik](https://goauthentik.io/), or simple JWT + bcrypt — wired through `IAuthService`.

---

## Cloudflare (sketch)

| Component | Suggestion |
|-----------|------------|
| Frontend | **Cloudflare Pages** — deploy Next.js (static + server functions) |
| Database | **Hyperdrive** → external Postgres (Neon, your OCI VM) **or** D1 (requires schema/RLS rework) |
| Blobs | **R2** — implement `IBlobStore` with S3 API |
| Auth | **Cloudflare Access** + service token, or Auth0/Clerk as `IAuthService` |
| API routes | Workers for `/api/admin/create-user` with service binding to Hyperdrive |

**Recommended path on Cloudflare:** Hyperdrive + existing Postgres migrations + new `Postgres*Repository` adapters — avoids rewriting RLS in D1.

**Workers constraint:** browser cannot hold service-role keys; keep privileged ops in Worker routes, as the relay keeps `/api/admin/create-user`.

---

## Adding a new backend provider (checklist)

| Step | Action |
|------|--------|
| 1 | Add id to `BackendProviderId` in `backend/config.ts` |
| 2 | Create `backend/providers/<name>/wire-<name>-backend.ts` |
| 3 | Implement `IAuthService`, `ICurrentUserProvider`; serve `/api/admin/create-user` for `IAccountProvisioner` |
| 4 | Implement repository interfaces in `wire-postgrest-backend.ts` |
| 5 | Implement blob adapters in `storage/providers/` + `wire-storage.ts` |
| 6 | Add `case` in `wire-backend.ts` |
| 7 | Document env vars in `.env.local.example` |
| 8 | Run contract tests (in-memory + live integration) |

Do **not** abstract PostgREST per-table — one adapter class per repository is the right granularity.

---

## Python SDK

The SDK does not touch the database, so a backend swap costs it nothing.
`python/weaveforge/container.py` wires everything against the `/api/sdk/*`
endpoints served by the desktop app's local HTTP server or the OCI relay using a
single bearer token, which is what keeps database URLs and keys out of training
environments. Whatever the backend runs on behind those endpoints, the SDK is
unchanged.

---

## Testing

```bash
npm run build:core
npm test -w @weaveforge/core
npm test -w @weaveforge/web
npm run check:solid
```

Live database contract tests (sign-in against Supabase Auth, data from the OCI server): set `WEAVEFORGE_SUPABASE_URL`, `WEAVEFORGE_SUPABASE_ANON_KEY`, and either `WEAVEFORGE_TOKEN` (preferred) or legacy `WEAVEFORGE_EMAIL` / `WEAVEFORGE_PASSWORD`.

---

## Related

- [`storage/README.md`](storage/README.md) — blob layer (R2 hot, OCI cold tiering)
- [DESIGN.md](../building/design.md) — SOLID, composition root, repository contracts
- [integrations.md](../using/integrations.md) — third-party services (Zotero, GitLab, …)
- [dev.md](../building/dev.md) — feature modules and facades
