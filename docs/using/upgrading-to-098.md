---
covers:
  - apps/web/src/features/workspace/application/auto-sync.ts
  - apps/web/src/features/workspace/ui/git-sync-dot.tsx
  - apps/relay/server/src/credential_crypto.rs
  - apps/relay/server/src/overleaf_workshop.rs
  - apps/shell/src/settings_secrets.rs
checked: 2027-01-02
---

# Upgrading from 0.9.x to 1.0.0 (and 0.9.8)

> **Historical note for 0.9.8 → 1.0.0 upgrades:** Starting in 0.9.8 and carried
> forward in **1.0.0**, WeaveForge opens your workspace folder directly with no
> local database and no upgrade gate. If you are upgrading from 0.9.6 or earlier,
> install **0.9.7** first so your legacy local database is migrated to workspace
> files before updating to 1.0.0 (see [The desktop app](desktop.md#upgrading-to-097)).

## Without an account

No account is needed. Your notes are plain files in your workspace folder, and no database is used.

## What changed since 0.9.7

- **Sync:** Offline sync is removed. Your notes are files in your workspace folder, and GitHub sync operates directly on that folder. Settings shows which repository the workspace backs up to.
- **Keys & retired routes:** The server no longer stores API keys, Overleaf Git links, or the SDK project list (`/api/settings/credentials`, `/api/overleaf/connections`, `/api/overleaf/reports`, `/api/sdk/projects` return `410 Gone`). On desktop, integration keys live in your OS keychain; on 0.9.7 upgrades, any key that could not be migrated automatically is listed so you can re-enter it in Settings.
- **Overleaf & sharing:** Live Overleaf editing runs in the desktop app; browser Overleaf sessions last 24 hours. Legacy calendar links are retired.
