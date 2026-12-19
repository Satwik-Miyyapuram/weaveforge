# WeaveForge Agent Rules

Canonical rules for all coding agents (Claude Code, Antigravity, Codex, Gemini CLI).

## Repo map

| Path | What |
| --- | --- |
| `apps/web` | Next.js static export + desktop UI (has scoped `AGENTS.md`) |
| `apps/shell` | Tauri Rust desktop shell + esbuild bridge (has scoped `AGENTS.md`) |
| `packages/core` | TS domain logic, no UI (has scoped `AGENTS.md`) |
| `packages/mod-api`, `packages/wf-wasm` | Mod API package and generated WASM wrapper |
| `crates/` | Rust crates: `wf-core`, `wf-store`, `wf-wasm`, `wf-bindings`, `wf-ink` (has scoped `AGENTS.md`) |
| `db/` | Migrations and schema for self-hosted OCI Postgres |
| `plugins/` | Product code (research MCP plugin, mod template), not agent config |

## Playbooks & references (read on demand, not up front)

| Task | Read |
| --- | --- |
| Testing, builds, WeaveForge Dev, desktop E2E, CDP | `.agents/skills/weaveforge-verify/SKILL.md` + `.agents/testing.md` |
| Buttons, toolbars, themes, density, control CSS | `.agents/skills/weaveforge-ui-controls/SKILL.md` + `.agents/ui-buttons.md` |
| Composited layers, tile/GPU/idle/input budgets | `.agents/ui-layers.md` |
| Database schema inspection or migrations | `.agents/skills/weaveforge-db-migration/SKILL.md` |
| Commits, DCO, generated docs, user docs, PR prep | `.agents/skills/weaveforge-release-and-pr/SKILL.md` |

**Read `.agents/ui-buttons.md` before touching any button, toolbar, theme, or control CSS.**

## Safety (non-negotiable)

- Never run destructive git or bulk delete commands (`git reset --hard`, `git clean -fd`, `git restore .`, `git checkout .`, `rm -rf`, `Remove-Item -Recurse`).
- Never kill, reinstall, drive, or point tests at the user's installed WeaveForge app or real workspace; test only in WeaveForge Dev built with `tauri.dev.json` (`.agents/testing.md`).
- Never delete or overwrite a file the user did not ask to change. In planning, change no files until approved.
- **Database is OCI Postgres, not Supabase.** Tables, RPCs, and files live in self-hosted Postgres on OCI (`infra/oci/docker-compose.yml`, container `weaveforge-postgres`, behind PostgREST at `api.weaveforge.org`). `supabase/` is **sign-in only** and stops at migration `0111`. **Never** use a Supabase MCP/connector (`apply_migration`, `execute_sql`, `list_migrations`, `list_tables`, etc.) to read or change schema. Migrations live in `db/` (`db/migrations/README.md`). Ask the user before applying any migration to production.

## Build, test & verification

- Prove every change before reporting it: a test that fails without it, or numbers and a screenshot from WeaveForge Dev.
- Fresh clone or worktree: run `npm ci && npm run generate` first (Rust bindings, WASM pkg, and docs map are generated, not committed).
- Batch code edits first, then verify: run Tier 0 (`npm run preflight`) and scoped Tier 1 tests between batches; run Tier 2 (`npm run check:pre-push`, `npm run check:rust -- --local`) and Tier 3 (`node scripts/dev-refresh.mjs --out <dev folder>` + `npm run test:e2e:desktop`) once per batch.
- Typecheck uses `tsgo` (`@typescript/native-preview`); do not switch back to `tsc`.
- When a user reports a desktop bug the E2E sweep missed, add a class-level check in `apps/web/e2e-desktop/sweep-checks.ts` first.

## Commits, DCO & docs

- Commit verified task changes before moving to the next request, with DCO sign-off (`git commit -s`, enforced by `check:dco`). Stage only your task's files; never commit unrelated working-tree changes or untracked files.
- User-visible changes update the covering `docs/using/` page and its `checked:` front-matter date in the same PR (`npm run check:docs`, `npm run check:docs-freshness`).
- Regenerate auto-maintained architecture/stats blocks with `npm run docs:generate` when code, MCP tools, or stats drift (pre-push aborts if stale).

## Context hygiene

- Search for symbols/patterns first, then read only needed line ranges (avoid reading whole files over ~300 lines).
- `docs/plans/`, `docs/internal/`, `docs/atlas.html`, `package-lock.json`, and `Cargo.lock` are hidden in `.ignore`; open by explicit path only when asked.
