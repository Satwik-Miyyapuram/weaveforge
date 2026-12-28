# Security Policy

WeaveForge is files-first on desktop: your personal workspace (notes, papers,
ink, experiments, plan, logbook) lives as plain files on your disk. Shared
organisation, collaboration, and relay data lives in Postgres on the project's
own server on Oracle Cloud (OCI), reached through PostgREST and the Rust relay
(`apps/relay/server`), with blobs in MinIO/R2, all behind Caddy at
`api.weaveforge.org`. Supabase is used for sign-in only: it issues the session
tokens, and PostgREST and the relay verify them against the shared JWT keys.
The web app holds the sign-in project's public anon key plus your session.
The Python SDK holds neither: on desktop it reads the local token file written
by **Settings → AI & MCP** (`~/.weaveforge/mcp.json`) to talk to the local
loopback API, or uses a `WEAVEFORGE_TOKEN` bearer token against the relay's
`/api/sdk/*` endpoints under Row-Level Security. Please treat credential
handling, local loopback auth, and access-control (RLS) issues as
security-sensitive.

Operational detail — the outbound-fetch policy, the full scope list, and
self-hosting guidance — is in [`docs/SECURITY.md`](docs/SECURITY.md).

## Data protection model

WeaveForge does **no encryption at rest of its own**. Your workspace is plain
files on your disk (and in your Git repo if you sync it); protect them with your
operating system's disk encryption (BitLocker, FileVault, LUKS). On desktop,
integration secrets (GitHub, Zotero, GitLab, Semantic Scholar, Mattermost,
Overleaf session) are stored in your operating system's **local keychain** —
the legacy server-side credential and Overleaf Git-link routes
(`/api/settings/credentials`, `/api/overleaf/connections`,
`/api/overleaf/reports`) are retired (`410 Gone`). What the server keeps
(orgs, shared items, live-share/collab relay data, ephemeral 24-hour Overleaf
browser sessions) sits in Postgres/relay storage with no database-level
encryption: the hosted instance relies on OCI's default block-volume encryption,
and a self-hosted one has whatever its disks have. **Postgres Row-Level
Security** is the access-control boundary — a row is readable only by its owner
or someone it is explicitly shared with (`shared_to_me`).

This is **not** end-to-end / zero-knowledge encryption: an operator with database
access can technically read server-stored shared content. Earlier versions
shipped client-side E2EE; it was dropped (and its tables removed in migration
`0099`) because the product already held a server-side recovery secret (so it
was never truly zero-knowledge) and the keyring/unlock/recovery burden
outweighed the guarantee it could honestly make. If you need the operator to be
unable to read shared server data, this deployment is not the right fit.

## Reporting a vulnerability

**Do not open a public issue for security reports.**

- Preferred: use GitHub's **private vulnerability reporting** —
  the repo's **Security → Report a vulnerability** tab.
- Alternatively, email the maintainer at **satwik.miyyapuram+weaveforge@gmail.com** with
  `SECURITY` in the subject.

Please include: a description, steps to reproduce, affected component
(web app / Python SDK / migrations), and impact. We aim to acknowledge within
a few days and will coordinate a fix and disclosure timeline with you.

## Scope

In scope: authentication/session handling, Row-Level Security policies in the
`db/migrations/`, secret handling in the web app and Python SDK, and the
signed-URL / storage-bucket policies.

Out of scope: issues in your own server or sign-in project configuration, and anything
requiring a compromised developer machine or leaked credentials that were not
mishandled by this codebase.

## Good practice for users

- The **anon key** is public by design — RLS is the security boundary. Never
  commit the **service_role** key, personal access tokens (`tt_…`), local MCP
  token files (`~/.weaveforge/mcp.json`), or your account password. `.env*`
  files are git-ignored.
- Protect your local workspace folder with OS disk encryption (BitLocker,
  FileVault, LUKS) and keep private Git sync repositories private.
- Scope experiments to a project (`WEAVEFORGE_PROJECT_ID`) and keep storage
  buckets private (the migrations set them private by default).
