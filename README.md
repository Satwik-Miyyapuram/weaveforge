# WeaveForge

[![CI](https://github.com/Satwik-Miyyapuram/weaveforge/actions/workflows/ci.yml/badge.svg)](https://github.com/Satwik-Miyyapuram/weaveforge/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL_3.0-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue.svg)](python/)

**One workspace for your whole research project** — papers, reading lists, citation graph, plan, logbook, report outline, experiments, vault notes, and lab collaboration. A nine-month thesis, a four-year PhD, or a postdoc that outlives both. Open-source and self-hostable under AGPL-3.0-only; hosted WeaveForge access and usage limits are part of the pricing plan.

Most research tools split the job: Zotero for papers, Notion for notes, wandb for runs, Google Docs for the write-up. WeaveForge keeps the **literature**, **plan**, **experiments**, and **writing** in one modular PWA, with optional Zotero sync, git integration, and supervisor sharing — so your advisor sees real objects, not screenshots.

---

## Products and architecture

| | **Desktop & Web app** (`apps/shell` + `apps/web`) | **Python SDK** (`python/`) |
|---|--------------------------|----------------------------|
| **What** | Files-first Tauri desktop app (Windows x64/arm64) and statically exported Next.js web app — library, ink, canvas, graph, plan, log, report/Overleaf, experiments, vault, mods, and sharing | Push runs, curves, and figures from training scripts |
| **Install** | Windows desktop installer or `npm ci && npm run generate` | `pip install weaveforge` (or `pip install -e python`) |
| **Best for** | Day-to-day research on your local workspace folder with optional Git sync and lab sharing | `@track_experiment`, Lightning/Keras callbacks, TensorBoard/wandb import |
| **Docs** | [Quick start ↓](#quick-start) · [Features ↓](#features) | [Python SDK ↓](#python-sdk) · [`python/README.md`](python/README.md) |

Personal workspace data lives as plain files on your disk; shared lab data,
collaboration rooms, and relay endpoints live on the OCI stack
(`apps/relay/server` + Postgres `db/migrations/`). Log a run in Python →
compare it in the dashboard next to the paper it implements.

---

## Why you use it as a researcher

- **Papers + graph + lists** — import from URL, arXiv, DOI, or Zotero; force-graph citations and `#tags`; nested reading lists.
- **Plan + logbook** — milestones with dependencies and compute estimates; markdown daily log; supervisor read access along the org tree.
- **Experiments tied to code** — branch/commit pinning, metric curves, artifact uploads, compare view for sweeps.
- **Report + vault** — nested report sections with progress; Obsidian-style vault pages for long-form notes.
- **Your notes as files** — mirror the workspace to a folder of plain Markdown that opens as an Obsidian vault, edit it out there, and pull the changes back with a diff shown first ([`docs/using/workspace-folder.md`](docs/using/workspace-folder.md)).
- **Collaboration** — share papers, experiments, sections, vault notes, or whole types with labmates; **pin shared items into your library**; comment threads and **co-editing** where granted.
- **Privacy model** — your workspace is plain files on your disk; WeaveForge adds no encryption at rest of its own. For what the server keeps, Postgres RLS is the access boundary (owner-or-shared); external **view links** (`/link?t=…`) with optional expiry. Not end-to-end encrypted.
- **Labs without IT** — professors create a lab and share three invite codes (professor / PhD / masters); join with a code or run **standalone**.

Built **TDD + SOLID**: framework-agnostic core (`@weaveforge/core`), repository contracts with shared test suites, feature facades for the UI, env-driven integrations (Zotero, GitHub, GitLab, Mattermost, Semantic Scholar).

---

## Quick start

**Prerequisites:** Node.js 22+, Rust through `rustup` (`rust-toolchain.toml` pins the version and
the `wasm32-unknown-unknown` target), `cargo install wasm-bindgen-cli --version 0.2.129` (it must
equal the `wasm-bindgen` crate in `Cargo.lock`), and the data stack: **Postgres 16 + PostgREST + Realtime on OCI**,
with MinIO for blobs, all behind Caddy ([`infra/oci/docker-compose.yml`](infra/oci/docker-compose.yml);
see [`docs/running/backend.md`](docs/running/backend.md)). Every row and every file lives there.

Supabase is used for **sign-in only**: Supabase Auth issues the session tokens, and the OCI stack
verifies them. No research data is stored in Supabase.

```bash
git clone https://github.com/Satwik-Miyyapuram/weaveforge.git
cd weaveforge
npm ci
npm run generate           # the Rust bindings, the WASM package and the docs map (not committed)
npm run build:core
npm run test:core          # the domain suite — no network, no browser
```

1. Copy `apps/web/.env.local.example` → `apps/web/.env.local`. Set `NEXT_PUBLIC_DATA_URL`, `NEXT_PUBLIC_REALTIME_URL`, and `NEXT_PUBLIC_RELAY_URL` to the Caddy gateway (e.g. `https://api.weaveforge.org` and `https://api.weaveforge.org/relay`), and `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY` to the auth project that issues sign-in tokens.
2. Apply the schema to the OCI Postgres with `npm run migrate:schema` (or the 3-phase `psql` order in [`db/README.md`](db/README.md): `0000_self_host_prereqs.sql` first, then `db/migrations/*.sql`, then self-hosted follow-ups `0025`–`0030`).
3. `npm run dev` → http://localhost:3000 — sign in, create a project, start adding papers.

Full setup (Auth providers, integrations, deploy): sections below and [`docs/building/dev.md`](docs/building/dev.md).

---

## Features

| Module | What you get |
|--------|----------------|
| **Papers** | Import, Zotero sync, summaries, `#tags`, annotations, figures, and Semantic Scholar citation alerts |
| **Graph** | Obsidian-style force graph — papers, tags, typed citation edges, auto-link via Semantic Scholar |
| **Reading lists** | Nested lists; papers can belong to many lists |
| **Plan** | Milestones, dependencies, compute fields, progress bar, Mattermost notifications |
| **Logbook** | Dated entries, hours, mood, markdown |
| **Report** | Nested outline, per-section status and word targets |
| **Experiments** | Runs, metrics, curves, git pins, compare table + overlaid charts |
| **Vault / Notes** | Wiki-style pages with asset attachments; collaborative editing |
| **Shared** | Inbox with native card UI; deep links; **Add to library** pins into Papers / etc. |
| **People** | Create/join lab with invite codes; org chart; role-scoped account creation; standalone mode |
| **Git** | Live branch/commit browser; track commit as experiment |
| **Settings** | Privacy panel, API tokens (Python SDK), Zotero, GitHub/GitLab, Mattermost, themes, delete account |

---

## Python SDK

**Experiment tracking that lives next to your thesis** — not a separate silo.

```bash
cd python && pip install -e '.[all,dev]'
```

```python
from weaveforge import track_experiment

@track_experiment(name="ablation lr=1e-4", sync={"tensorboard": "runs/exp1"})
def train(run):
    for step in range(1000):
        run.log_metric("val_loss", loss, step=step)
    run.log_figure(fig, name="samples")
    return {"val_acc": 0.91}

train()
```

- **Decorator or context manager** — creates experiment, logs curves to `experiment_metrics`, uploads artifacts, sets status on exit.
- **Framework callbacks** — `weaveforge.integrations.lightning`, `.keras`.
- **Import existing runs** — TensorBoard, wandb, or custom `MetricSource` (Open/Closed).
- **CLI** — `weaveforge import-tb`, `weaveforge import-wandb` (listing experiments via the remote API is not yet implemented; use the desktop or web dashboard).

On desktop, press **Connect** in **Settings → AI & MCP** and the SDK reads
`~/.weaveforge/mcp.json` automatically. For remote/CI runs, generate a token in
**Settings → Access tokens**, then configure:

```bash
export WEAVEFORGE_TOKEN=tt_...
export WEAVEFORGE_API_URL=https://api.weaveforge.org/relay
export WEAVEFORGE_PROJECT_ID=<uuid>
```

Details: [`python/README.md`](python/README.md).

---

## Architecture

```
packages/core/     Domain entities, repository interfaces, use-cases (no React, no data-access SDK)
apps/web/          Next.js PWA — features/{domain,application,infrastructure,ui}
                   bootstrap.ts = composition root; container/facades/ = UI API (ISP)
python/            Same contracts for experiment push + sync sources
db/                SQL migrations — single schema source of truth
```

- **Dependency inversion** — UI and scripts depend on interfaces; the PostgREST/Postgres adapters live in infrastructure.
- **Feature modules** — `registry.ts` builds nav; extend via ports + composition root (see [`docs/using/extensions.md`](docs/using/extensions.md)).
- **RLS everywhere** — anon key in the browser is fine; Postgres policies enforce access. Sharing adds read/comment; writes stay owner-only.

Deep dive: [`docs/building/design.md`](docs/building/design.md) · [`docs/using/extensions.md`](docs/using/extensions.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) (SOLID PR checklist) · `npm run check:solid` · `npm run check:dry`

---

## Documentation

Ordered the way you meet the project: use it, host it, then build on it. The
same split is the folder layout — [`docs/README.md`](docs/README.md) is the
index.

### 1 — Using WeaveForge

| Doc | Contents |
|-----|----------|
| [`docs/using/citations-and-overleaf.md`](docs/using/citations-and-overleaf.md) | Reading → notes → report → LaTeX: citations, excerpts, Overleaf export |
| [`docs/using/search.md`](docs/using/search.md) | One search box over papers, notes, experiments, PDF text and annotations |
| [`docs/using/paste.md`](docs/using/paste.md) | What happens to text pasted from a PDF, terminal, spreadsheet, or chat |
| [`docs/using/collaborative-editing.md`](docs/using/collaborative-editing.md) | Two people in one note, live cursors, no overwrite prompt |
| [`docs/using/organisations.md`](docs/using/organisations.md) | Labs: create or join with an invite code, roles, who sees whom |
| [`docs/using/desktop.md`](docs/using/desktop.md) | The desktop & mobile apps — Windows, Mac, Android install & offline mode |
| [`docs/using/workspaces.md`](docs/using/workspaces.md) | Projects & workspaces — project boundaries, switching, multi-pane editor |
| [`docs/using/workspace-folder.md`](docs/using/workspace-folder.md) | A folder of plain Markdown that mirrors your workspace, and reads your edits back |
| [`python/README.md`](python/README.md) | Python SDK — push ML runs into the same dashboard |
| [`docs/building/mcp.md`](docs/building/mcp.md) | Local desktop MCP server and `weaveforge-research` bridge (31 tools) |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history (whole project) |

### 2 — Hosting WeaveForge

| Doc | Contents |
|-----|----------|
| [`docs/running/backend.md`](docs/running/backend.md) | The backend: the OCI data stack, and sign-in |
| [`docs/running/postgres-provider.md`](docs/running/postgres-provider.md) | What the `postgres` backend provider actually selects |
| [`docs/running/oracle-shift.md`](docs/running/oracle-shift.md) | Start-to-finish move onto Oracle Cloud free tier |
| [`docs/running/storage/README.md`](docs/running/storage/README.md) | Blob storage as its own composition layer (R2, tiering, growth) |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Vulnerability reporting, RLS scope, data protection model |
| [`docs/using/integrations.md`](docs/using/integrations.md) | Zotero, Git, Mattermost — provider setup and env vars |
| [`docs/building/release.md`](docs/building/release.md) | The four release tracks: Desktop (Windows), Python SDK (PyPI), Android, and iOS |

### 3 — Developing WeaveForge

| Doc | Contents |
|-----|----------|
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Start here — PR checklist, dev workflow, sign-off |
| [`docs/building/dev.md`](docs/building/dev.md) | Adding features and integrations, testing hooks, **enforced source hygiene** |
| [`docs/building/design.md`](docs/building/design.md) | Architecture, SOLID boundaries, module pattern |
| [`docs/using/extensions.md`](docs/using/extensions.md) | Extension seams — integrations, modules, backend, Python sync |
| [`docs/building/themes.md`](docs/building/themes.md) | CSS-variable theming, light/dark, card accent palette |

---

## Install & configure (detailed)

### Monorepo layout

```
apps/web/         Next.js static export + desktop UI
apps/pitch/       Static export of the pitch site (GitHub Pages)
apps/shell/       Tauri desktop shell (Windows x64/arm64; local HTTP/MCP, keychain, ink recogniser)
apps/android/     Android inking shell (WebView + stylus overlay + deadlines widget)
apps/ios/         iOS WKWebView shell (unsigned sideload build)
apps/relay/       Rust relay crates (`wf-relay`) and OCI relay server (`apps/relay/server/src/routes.rs`)
crates/           Rust core: wf-core, wf-ink, wf-wasm, wf-bindings, wf-store (see docs/building/core/)
packages/core/    @weaveforge/core — shared domain + use-cases
packages/mod-api/ @weaveforge/mod-api — workspace mod API & manifest validator
packages/wf-wasm/ wf-core + wf-ink as wasm, with types generated from Rust
plugins/          weaveforge-research (local MCP bridge + skill) and create-weaveforge-mod CLI
db/               SQL migrations 0001…0171 for the OCI Postgres (see db/migrations/README.md)
infra/oci/        Docker Compose for the OCI server
python/           weaveforge Python SDK
docs/             using/ building/ running/
```

### Database and auth

**Data: self-hosted on OCI.** Postgres 16, PostgREST, Realtime, `weaveforge-relay`, and MinIO behind Caddy, from
[`infra/oci/docker-compose.yml`](infra/oci/docker-compose.yml). Apply the schema in three phases via
`npm run migrate:schema` (or see [`db/README.md`](db/README.md)).

**Sign-in: Supabase Auth.** It issues the session tokens and nothing else; the OCI stack verifies
them (`JWT_KEYS` carries the auth project's public keys). In the auth project, enable Email (and
optionally Google) and add `http://localhost:3000` to the redirect URLs.

### Environment (`apps/web/.env.local`)

```ini
# The data API, realtime, and relay: the Caddy gateway on the OCI box.
NEXT_PUBLIC_DATA_URL=https://<your-host>
NEXT_PUBLIC_REALTIME_URL=https://<your-host>
NEXT_PUBLIC_RELAY_URL=https://<your-host>/relay
# Sign-in only: the auth project that issues session tokens.
NEXT_PUBLIC_SUPABASE_URL=https://<your-auth-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...
# Optional integration overrides — see docs/using/integrations.md
```

### Database

```bash
# Preferred (handles all 3 phases and guards against replaying over a populated DB):
npm run migrate:schema

# Or manually in 3 phases:
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations-self-hosted-postgres/0000_self_host_prereqs.sql
for f in db/migrations/*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
for f in db/migrations-self-hosted-postgres/*.sql; do
  [ "$f" = "db/migrations-self-hosted-postgres/0000_self_host_prereqs.sql" ] && continue
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
```

Apply the full chain in three phases (`0000_self_host_prereqs.sql` first, `db/migrations/*.sql` second, then self-hosted follow-ups `0025`–`0030`). Notable groups: org hierarchy (`0015`), sharing (`0018`), vault (`0027`), invite codes (`0028`), library pins (`0029`), share links (`0047`–`0049`), API tokens (`0061`), standalone role (`0064`), database hardening (`0078`–`0088`), E2EE table removal (`0099`), experiment metric chunks (`0115`), and files-first server/shared-copy tables (`0161`–`0171`). Full list: [`db/migrations/README.md`](db/migrations/README.md).

### Collaboration

- **Share** individual items or whole types with labmates; recipients use **Shared with me** and can **pin** into their library.
- **Co-editing** — vault notes and logbook entries are live multi-user documents: peer cursors, presence, no save button and no overwrite. Backed by a Yjs CRDT over Realtime, durable in `crdt_updates`. See [Collaborative editing](docs/using/collaborative-editing.md).
- **Labs** — Settings → People → create/join lab or continue standalone. Professors get three invite codes.
- **Supervisor view** — read-only access to supervisees' milestones and log entries along the org tree.

On first sign-in, complete org setup in **Settings → People** (create/join a lab or continue standalone). Professors receive three invite codes for provisioning accounts.

---

## Scripts

**Before opening a PR, run one command:**

```bash
npm run check:all
```

That is the same gate CI runs — typecheck across every workspace, lint,
`check:boundaries`, the core / web / desktop suites, and a production Next.js
build. Everything below is a piece of it, useful when you want a faster loop.

```bash
npm run generate         # bindings + WASM package + docs map (dev, build and test also run the first two)
npm run dev              # web app @ :3000
npm run build:core       # compile @weaveforge/core
npm run test:core        # domain + contract tests
npm run test:web         # web unit suite
npm run test:integration:web
npm run typecheck        # all workspaces
npm run lint
npm run check:boundaries # every architectural check below, in one go
npm run check:solid      # boundary lint (UI ↔ facades, no cross-feature /ui imports)
npm run check:dry        # DRY lint (pin/share/owner-label patterns centralised in core)
npm run check:hygiene    # source hygiene — see docs/building/dev.md
npm run dev --workspace @weaveforge/pitch     # pitch site @ :3300
npm run build --workspace @weaveforge/pitch   # static export -> apps/pitch/out
```

---

## Deploy

- **Web** → Vercel (or any Node host): root `apps/web`, set `NEXT_PUBLIC_DATA_URL`, `NEXT_PUBLIC_REALTIME_URL` and the sign-in keys, and add the production URL to the auth project's redirects.
- **Database and files** → the OCI stack, per [`docs/running/backend.md`](docs/running/backend.md).
- **Pitch site** → GitHub Pages, built from `apps/pitch` by
  [`.github/workflows/pages.yml`](.github/workflows/pages.yml) on every push to
  `main` that touches it. See [The pitch site ↓](#the-pitch-site).

Self-hosting has no WeaveForge subscription fee; infrastructure providers may
still charge for compute, storage, email, backups, and bandwidth. Hosted
WeaveForge pricing and usage limits are planned separately.

---

## The desktop app

`apps/shell` is a Tauri window that loads the statically exported web app
(`apps/web`) and adds native capabilities: local files, OS keychain, Git sync,
local HTTP/MCP server (`apps/shell/src/local_http/`), and ink recognition.
`1.0.0` desktop releases ship Windows x64 and arm64 installers (Tauri-updater
signed; not Windows Authenticode code-signed yet). iOS `1.0.0` ships as an
unsigned `.ipa` for sideloading. See [`docs/building/release.md`](docs/building/release.md).

```bash
npm run dev --workspace @weaveforge/web           # the app, on :3000
npm run tauri --workspace @weaveforge/shell dev   # a window pointed at it
```

## The pitch site

A public product page lives at `/pitch` in the app and is published to GitHub
Pages as a static site.

It is **not a copy**. `apps/pitch` is a second Next app that re-exports the
same page component the app serves — so every card on the marketing page is the
product's own `<EntityCard>`, painted by the same `apps/web/src/app/styles/`
and themed by the same tokens in `apps/web/src/app/themes/`. Change a card in
the product and the published page changes with it.

Both `apps/web` and `apps/pitch` statically export (`apps/web` talks to
`apps/relay/server/src/routes.rs` on OCI and `apps/shell/src/local_http/` on
desktop); `apps/pitch` stays a minimal standalone export so the public landing
page deploys to GitHub Pages without shipping the full research workspace bundle.

```bash
npm run dev --workspace @weaveforge/pitch      # :3300
npm run build --workspace @weaveforge/pitch    # -> apps/pitch/out
```

**Publishing** needs two things set once in the repository:

1. **Settings → Pages → Source: GitHub Actions.** Without this the deploy step
   has nowhere to publish to.
2. **An `APP_URL` repository variable** pointing at the deployed app — it is
   where the page's "Open the app" buttons go. Without one they fall back to
   this repository rather than looping visitors back to the pitch page.

The workflow sets `BASE_PATH` to the repository name so assets resolve under
`user.github.io/<repo>/`; set it to empty for a custom domain at the apex. It
also writes `.nojekyll`, because Jekyll silently drops the `_next/` directory
that every stylesheet and script lives in.

---

## License

**[AGPL-3.0-only](LICENSE)** — the entire repository, including the Python SDK and the MCP plugin. No permissive carve-outs.

WeaveForge is open source for the researchers who use it, and the copyleft is what keeps it that way. If you modify WeaveForge and make it available over a network, AGPL-3.0 section 13 requires that you offer your users the corresponding source of your version. You may not take this work private.

Using or self-hosting WeaveForge places no obligations on you. Self-hosting has no subscription fee.

[`LICENSE`](LICENSE) · [`NOTICE`](NOTICE) · [`CONTRIBUTORS.md`](CONTRIBUTORS.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md)
