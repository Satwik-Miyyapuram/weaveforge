# How WeaveForge is put together

A map of the whole thing: where the code lives, what each surface can do, and
which of those things still work with the network unplugged.

It is written for somebody deciding where a change belongs, and for anybody who
wants to know what runs on their machine and what does not.

## The shape of it

One codebase, four surfaces, one schema.

- **`crates/wf-core` & `crates/wf-ink`** — the pure Rust rules (compiled to
  WebAssembly via `crates/wf-wasm` → `packages/wf-wasm` and linked natively by
  `apps/shell` and `apps/relay`): citation keys, LaTeX section trees, the paste
  pipeline, search ranking, ink geometry/outlines, and OneNote import.
- **`crates/wf-store`** — native workspace folder I/O, Git sync, merge bases,
  and on-device embeddings (`apps/shell` only).
- **`packages/core`** — TypeScript domain types, repository interfaces, and
  use-cases with no framework and no database in them. Everything in JS/TS
  depends on this.
- **`apps/web`** — the app. Statically exported screens, features, and backend
  wiring. The browser runs this; so does the desktop window, unchanged.
- **`apps/relay`** — the OCI HTTP/WebSocket relay server (`apps/relay/server/src/routes.rs`)
  serving proxies, SDK routes, org routes, blobs, and live co-editing rooms.
- **`apps/shell`** — the Tauri desktop shell. Only what a window can do and a
  tab cannot: the keychain, a folder on your disk, local HTTP/MCP server
  (`apps/shell/src/local_http/`), ink recognition, the menu, updates.
- **`apps/pitch`** — the public site, including this page.
- **`python/weaveforge`** — the SDK training scripts import.
- **`db/migrations`** — the schema, applied in the same order to a hosted
  database and to the one in your app's folder. There is no second schema.

## What runs where

Three ways to run it, and they are not three versions. The same feature code
sits above every one of them; what changes underneath is the database client,
the identity, the auth service and the blob store — four things, swapped at
startup.

| | In a browser | Desktop, signed in | Desktop, no account |
| --- | --- | --- | --- |
| Where data lives | Hosted Postgres | Hosted Postgres | Markdown and files in the project folder |
| Who you are | Your account | Your account | One local user |
| Attachments | Object storage | Object storage | A local table |
| Integration tokens | Sealed with a server key | Sealed with a server key | This computer's keychain |
| Needs a network | Yes | Yes | No |

## Offline, precisely

"Works offline" is a claim worth being exact about. A copy with no account makes
no outbound request at boot, and these work with the network unplugged:

| Feature | Offline | How |
| --- | --- | --- |
| Projects, notes, papers, lists, reports | Yes | Ordinary rows in the local database |
| The editor, including typing in a document | Yes | The CRDT log is still written; the sync channel is not opened, because there is nobody to reach |
| The workspace folder mirror | Yes | The shell reads and writes the folder directly |
| The workspace editor — panes, explorer, quick open | Yes | Pane layout, tree and fuzzy match are client logic; the documents are rows in the local database |
| Experiments, and training scripts logging into them | Yes | The loopback API answers the SDK's own routes |
| The MCP server | Yes | Same database, same rows |
| Reading a PDF — outline, citation links, figure links | Yes | Parsed from the text layer on the client; the reference list and in-text mentions are found by core's parsers |
| The citation popover's record — title, venue, DOI | No | Looked up on arXiv, Crossref, Semantic Scholar and OpenAlex, then cached for thirty days keyed by the text's fingerprint |
| Linking and editing an Overleaf report | Yes | The token sits in the keychain; the row is an ordinary row |
| Opening an Overleaf report's contents | No | It is a clone from overleaf.com — offline means no server of ours, not no Overleaf |
| Attachments logged from a training script | No | Blobs, and the loopback API only runs SQL |
| Sharing, supervision, anything with a second person | No | Account features |

### Why the editor needed a fix rather than a flag

The editor opens a realtime channel to carry other people's keystrokes. That
channel is built from configuration compiled into the app, not from whichever
database the app is talking to — so a copy with no account opened it anyway,
failed on every keystroke, and put a "live sync unavailable" notice under a
document nobody else can open. Now the provider takes a `live` flag: solo means
no transport, not no history. The document is still recorded; nothing is sent.

### Why Overleaf needed a keychain

Linking an Overleaf report does three jobs, and only one of them needs a server.
The rows are ordinary rows. The LaTeX parse is a pure function in `core`. Only
holding the token needs somewhere safe — and on a server that is a key the
browser never sees. The equivalent this machine has is its own keychain, so the
token is kept there, the clone happens in the shell, and the page never holds
the credential either way. The clone code is not duplicated: the shell imports
the app's own reader.

## How big it is

Counted from the files git is tracking, not remembered — run `npm run docs:generate` to refresh it.

<!-- generated:code-map -->

<!-- Generated by scripts/update-docs.mjs — run `npm run docs:generate`. -->

| Where | Size | What lives there |
| --- | --- | --- |
| `packages/core` | 22,997 lines | Domain and application logic shared by every surface |
| `apps/web` | 309,004 lines | The app itself: screens, features, API routes, backend wiring |
| `apps/shell` | 51,245 lines | The Tauri shell — what only an installed app can do |
| `crates` | 230,581 lines | Rust core, store, WASM, bindings, and ink crates |
| `apps/relay` | 42,638 lines | Collaboration and sync relay server |
| `apps/pitch` | 488 lines | The public site and this documentation |
| `python/weaveforge` | 3,527 lines | The SDK training scripts import |
| `python/tests` | 2,536 lines | Its tests |
| `db/migrations` | 165 files | The schema, as an ordered sequence |
| `docs` | 157 files | Documentation, this page included |

**663,016 lines of code in all**, across 4,008 source files.

<!-- /generated:code-map -->

## The IPC surface

Everything the desktop shell can do that a tab cannot goes through one of these,
a Rust command in `apps/shell/src`, typed once in the generated
`apps/shell/bridge/bindings.ts` and wrapped by `desktop-bridge.ts`. Two are pushed the other way — main to renderer — because
they are events nobody asked for: a sign-in finishing, and somebody else
changing the folder.

<!-- generated:desktop-ipc -->

<!-- Generated by scripts/update-docs.mjs — run `npm run docs:generate`. -->

75 typed commands:

- `local_api_call` — `localApiCall`
- `local_file_read` — `localFileRead`
- `local_file_write` — `localFileWrite`
- `local_file_remove` — `localFileRemove`
- `preference_write` — `preferenceWrite`
- `secret_read` — `secretRead`
- `secret_write` — `secretWrite`
- `secret_clear` — `secretClear`
- `sdk_inbox_drain` — `sdkInboxDrain`
- `device_settings_read` — `deviceSettingsRead`
- `device_settings_patch` — `deviceSettingsPatch`
- `file_delete` — `fileDelete`
- `watcher_rescan` — `watcherRescan`
- `git_file_history` — `gitFileHistory`
- `vault_root` — `vaultRoot`
- `vault_choose` — `vaultChoose`
- `pick_folder` — `pickFolder`
- `workspace_setup` — `workspaceSetup`
- `workspace_skip` — `workspaceSkip`
- `vault_missing` — `vaultMissing`
- `vault_retry` — `vaultRetry`
- `vault_forget` — `vaultForget`
- `vault_read` — `vaultRead`
- `vault_read_many` — `vaultReadMany`
- `vault_write` — `vaultWrite`
- `vault_write_if` — `vaultWriteIf`
- `vault_list` — `vaultList`
- `vault_stat` — `vaultStat`
- `vault_remove` — `vaultRemove`
- `vault_rename` — `vaultRename`
- `vault_rename_new` — `vaultRenameNew`
- `vault_sync` — `vaultSync`
- `vault_commit` — `vaultCommit`
- `vault_log` — `vaultLog`
- `vault_file_log` — `vaultFileLog`
- `vault_read_at` — `vaultReadAt`
- `github_connect_start` — `githubConnectStart`
- `github_connect_finish` — `githubConnectFinish`
- `github_connect_cancel` — `githubConnectCancel`
- `fetch_title` — `fetchTitle`
- `fetch_image` — `fetchImage`
- `zotero_local` — `zoteroLocal`
- `update_check` — `updateCheck`
- `sign_in_listening` — `signInListening`
- `app_log_report` — `appLogReport`
- `app_log_read` — `appLogRead`
- `app_log_reveal` — `appLogReveal`
- `app_storage_usage` — `appStorageUsage`
- `app_storage_clear` — `appStorageClear`
- `local_artifacts_delete` — `localArtifactsDelete`
- `overleaf_read` — `overleafRead`
- `overleaf_sync` — `overleafSync`
- `mattermost_sign_in` — `mattermostSignIn`
- `overleaf_sign_in` — `overleafSignIn`
- `mattermost_post` — `mattermostPost`
- `ink_available` — `inkAvailable`
- `ink_recognise` — `inkRecognise`
- `ink_haptics_available` — `inkHapticsAvailable`
- `ink_haptics` — `inkHaptics`
- `embed_load` — `embedLoad`
- `embed_texts` — `embedTexts`
- `embed_unload` — `embedUnload`
- `model_downloads` — `modelDownloads`
- `cancel_model_downloads` — `cancelModelDownloads`
- `menu_model` — `menuModel`
- `menu_invoke` — `menuInvoke`
- `title_bar_colors` — `titleBarColors`
- `window_focus` — `windowFocus`
- `window_icon_set` — `windowIconSet`
- `plan_widget_state` — `planWidgetState`
- `plan_widget_set` — `planWidgetSet`
- `plan_widget_theme` — `planWidgetTheme`
- `plan_widget_palette` — `planWidgetPalette`
- `plan_widget_open` — `planWidgetOpen`
- `plan_widget_data` — `planWidgetData`

<!-- /generated:desktop-ipc -->

The number is deliberately visible. A codebase this size is a cost, and a figure
that only ever goes up is a figure somebody should be arguing with.

## Where to put a change

- A pure domain rule shared across Rust, WASM, and TS — **`crates/wf-core`** (or **`crates/wf-ink`** for ink geometry) exported through `crates/wf-wasm`; TS-only use-cases and ports live in **`packages/core`**.
- Native workspace folder, Git, or embedding I/O — **`crates/wf-store`**.
- A screen, or a rule about how one behaves — **`apps/web/src/features`**.
- A server-side relay or collab route — **`apps/relay/server/src`**.
- Something only an installed window can do — **`apps/shell/src`**, exposed
  as Tauri commands in `commands.rs` and typed once in `apps/shell/bridge/bindings.ts`.
- A column — a new migration in **`db/migrations`**. Never an edit to an
  old one; they have already run on other people's machines.

## Related

- [The atlas](../atlas.html) — the same map drawn out, one page, every figure
  read off this commit by `scripts/build-atlas.mjs`
- [The desktop app](../using/desktop.md) — including working without an account
- [The workspace folder](../using/workspace-folder.md)
- [Collaborative editing](../using/collaborative-editing.md)
- [Integrations](../using/integrations.md)
- [Design principles](design.md)
- [Core modules](core/README.md)
