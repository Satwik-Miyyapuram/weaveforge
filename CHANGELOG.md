# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and every track
follows [Semantic Versioning](https://semver.org/).

**Four tracks, four version numbers.** The desktop app, the Python SDK, the
Android app and the iOS app are released separately and number themselves separately — see
[`docs/building/release.md`](docs/building/release.md). Entries go under the
track they belong to, and a release heading names its track. 0.6.0 and every
release before it were cut in lockstep, so those headings cover all three
tracks at once.

## [Unreleased]

## [1.1.0] - 2027-01-02

Desktop (`v1.1.0`), Android (`android-v1.1.0`), and iOS (`ios-v1.1.0`) aligned to `1.1.0` (Python SDK unchanged).

### End-to-End Researcher Workflow Suite
- **Added:** Instant **Markdown | LaTeX** dual-mode editing in Report sections (`LatexSectionEditor`), with live CodeMirror LaTeX syntax highlighting, dirty-buffer flush on switch/unmount, and 1-click **Convert draft to LaTeX** preserving live edits.
- **Added:** **Venue LaTeX Templates** (**NeurIPS**, **ICML**, **ICLR**, **IEEE**, **ACM**, **MSc/PhD Thesis**) in Overleaf/LaTeX export, **Pre-Submission Readiness Check** on `/report`, and **1-Click Shareable Offline HTML Research Bundle** (report sections, IEEE references, collapsible BibTeX, and experiment comparison tables).
- **Added:** **Report Used-Only `.bib` & Reference Lists** (Copy used `.bib`, Download `references.bib`, Copy IEEE/APA references) and grouped nested Copy/Download export menus.
- **Added:** **PDF Figure, Table & Equation Snip** in the PDF Reader (box-select any region → live preview with editable caption, Copy Markdown + clickable page backlink, Copy PNG, Download PNG).
- **Added:** **Full-Text PDF Passage Search in `Ctrl+K`** across extracted PDF text in the active project, jumping directly to the matching page.
- **Added:** **1-Click MV3 Browser Clipper** (`apps/browser-clipper/`) for arXiv, DOI, PubMed, IEEE, ACM, OpenReview, and general webpages (with strict loopback-only URL validation and arXiv YYMM year resolution).
- **Added:** **Interactive Citation Snowballing in Graph** (OpenAlex Cited-by & References with 1-click add & link), **Automated Paper Watchlist** (saved OpenAlex topic/author alerts), **Bulk Metadata & Open-Access PDF Enrichment**, **Cross-Paper Highlights Hub**, **Scoped Reading-List `.bib` / `.ris` Export**, **Lit-Review Matrix Export** (Authors & Venue + `booktabs` LaTeX/Markdown/CSV), **Experiment Runs `booktabs` LaTeX/CSV & Chart PNG Export**, inline **CSV/TSV → Markdown table paste**, and **Submission Deadline Countdown**.

### OS-Level RAM Reduction & Runtime Performance
- **Changed:** Reduced steady-state Chromium OS Private RAM by **55.2%** (`891.9 MB → 399.3 MB` after 72 route switches + 15 s idle) and Renderer OS Private RAM by **67.8%** (`768.1 MB → 247.1 MB`, negative drift, zero DOM/listener/canvas leaks).
- **Changed:** Disabled ONNX Runtime's unshrinkable CPU memory arena (`with_arena_allocator(false)`), lowered embedder batch size (`32 → 12`), max loaded models (`2 → 1`), and idle eviction (`300 s → 60 s`) — cutting **100–280 MB RSS** in Desktop Shell.
- **Changed:** Switched PDF pen mode (`<PdfInkPen>`) from 3–5 concurrent 9.2 MB WASM `ink-worker` instances to a lazy single on-demand worker with 20 s idle teardown (**80–180 MB RAM saved** on PDF open in Workspace/pen mode).
- **Changed:** Gated offscreen PDF `<CitationTextLayer>` and `<FindOverlay>` to visible `±2` pages, released all-page `pageItems` after analysis settles, skipped duplicate `outlinePages` when native bookmarks exist (**40–100+ MB saved per large PDF**), eliminated PDF scroll `IntersectionObserver` LoAF stalls (`5 → 0`), and lowered WebView2 away trim (`300 s → 45 s`) + `.NET 8` ink helper idle eviction (`300 s → 60 s`, cached `haptics_unavailable`).
- **Changed:** Added `KeepAliveProvider` 15 s hidden route eviction, `PaneLeafView` LRU cap & hidden background-tab trim, `WorkspaceHost` 90 s/hide hibernation, `WorkspaceMetricsStore` subscriber-based text pruning, and `cacheRepo` / `screen-cache` / `blob-fetch-cache` hide-eviction.
- **Changed:** Accelerated core Rust/WASM and PDFium workloads: `buildGraphData` **4.75×**, `PDFium pageTextItems` **4.21×**, `buildWikiIndex` **23.9×**, `buildWorkspaceTree` **6.7×** (zero-alloc ASCII `locale_compare`), `simplifyInkPath` **300–400×**, `matchVocabulary` **22×**, `VectorIndex` streaming codec (**-61.9%** peak WASM linear memory, `64.44 → 24.56 MB`), unified JSON-out WASM FFI (`2,620.7 KB gz`, 51 KB under budget), and prefix/suffix-stripped `text_diff` avoiding 16 MiB LCS spikes.

### Handwriting Recognition Overhaul
- **Improved:** Five end-to-end handwriting accuracy overhauls across `wf-ink` and `ink-recogniser.exe`: Theil–Sen slant-aware line segmentation (up to ±7° unruled slant), tight 7 mm ruled descender/ascender separation, 1-point tapped `i`-dots/periods, horizontal interval overlap for `t`-bars/`i`-dots, standalone inline operator/arrow ordering (`y = mx + c`, `loss → 0.05`), enclosing-box & underline exclusion while preserving continuous cursive words (`minimum`), horizontal/diagonal/short strikethrough & zig-zag scratch-out word deletion, smart punctuation/bracket/decimal/hyphen joining (`see [12]`, `3.14`, `k-means`, `f(x)`), alphanumeric ML/math token protection (`GPT4`, `ResNet50`, `3D`, `L2`, `F1`), `-log x` vs fused bullet guard, and `0.25 DIP` duplicate-point thinning.

### Security, Relay, Desktop Shell & Mod-API Reliability
- **Fixed:** Critical missing `Range: bytes=<offset>-` header on multi-chunk `206` Overleaf PDF downloads (`apps/relay`), Collab WAL durability and truncate-vs-append version race, DNS lookup timeouts & double-DNS removal, zero-copy blob uploads, and Shell `vault.read()` / Tokio async offloading / local HTTP write timeout.
- **Fixed:** Blocked HTTP redirect bypass of `network:<host>` permissions in `@weaveforge/mod-api`, fixed `ObsidianVault` recursive indexing / `stat()` / binary `requestUrl` / YAML quoting / plugin lifecycle cleanups, fixed 9 NaN `sort_by` driftsort panics in `wf-core`, hardened MCP server backpressure/`EPIPE` handling, and added `writeIfChanged` build caching.

## [1.0.6] - 2027-01-01

Desktop (`v1.0.6`), Android (`android-v1.0.6`), and iOS (`ios-v1.0.6`) aligned to `1.0.6` (Python SDK unchanged).

### Onboarding & Workspace
- **Added:** Interactive 4-step first-run **Welcome to WeaveForge** setup wizard (`OnboardingWizard`) with live Light/Dark, theme, surface style, and card colour preview, inline project creation (plus optional sample workspace seeding in both local-folder and signed-in cloud/web modes), 1-click links to Zotero, Obsidian plugins, and Local AI/MCP, and essential keyboard shortcuts.
- **Added:** Dismissible **Getting started** card on Home (`GettingStartedCard`) with live progress chips and a **Setup guide** button to re-open the wizard anytime.
- **Changed:** Empty workspace screen (`ProjectsScreen`) now offers both **+ New project** and **Explore sample project** across all modes.

### Docs & Automation
- **Added:** Automatic `docs.weaveforge.org` and `demo.weaveforge.org` builds and SSH deploys on push to `main` via `.github/workflows/docs-site.yml`.
- **Changed:** Full-width sticky interactive demo dock on `docs.weaveforge.org` with bundled local PDF and fixture literature search.

## [1.0.5] - 2026-12-31

Desktop (`v1.0.5`), Android (`android-v1.0.5`), and iOS (`ios-v1.0.5`) aligned to `1.0.5` (Python SDK unchanged).

### Local MCP Server
- **Added:** `get_ink_notes` — renders handwritten ink note pages (`.inkb` paged and flowing chunks) to crisp PNG images returned as MCP image blocks so multimodal AI assistants can read handwriting, equations, and drawings directly with vision/OCR.
- **Added:** `export_bibtex` — exports papers as `.bib` entries with unique cite keys, with optional filtering by paper, reading list, reading status, or project.
- **Added:** `suggest_paper_add` — proposes adding a new paper (`title`, optional `authors`, `year`, `doi`, `url`, `abstract`) through the human-in-the-loop review queue (`/ai-review`).

## [1.0.4] - 2026-12-30

Desktop (`v1.0.4`), Android (`android-v1.0.4`), and iOS (`ios-v1.0.4`) aligned to `1.0.4` (Python SDK unchanged).

### Desktop & Mods
- **Fixed:** `weaveforge://install?repo=<owner/repo>` deep-links from `mods.weaveforge.org` now open **Settings → Mods & plugins** directly (reading both `?tab=mods`/`?install=` and `#settings-mods`) and display the 1-click **Install & enable** confirmation modal on both cold start and already-running launches, clearing `?install=` cleanly on close or completion.

## [1.0.3] - 2026-12-30

Desktop (`v1.0.3`), Android (`android-v1.0.3`), and iOS (`ios-v1.0.3`) aligned to `1.0.3` (Python SDK unchanged).

### Desktop & Mods
- **Added:** `weaveforge://install?repo=<owner/repo>` desktop deep-link protocol registered by the Windows NSIS installer (`HKCU\Software\Classes\weaveforge`) and handled on both cold start and already-running launches so clicking **Install** on `mods.weaveforge.org` opens WeaveForge Desktop directly on the 1-click mod install dialog.

### Docs & Demo
- **Fixed:** Static demo PDF loading via `/api/pdf-proxy` intercept in `demo-bridge.js`, default full-color cards with tilt disabled, content-hash cache-busting for `site.css`, `site.js`, and `bridge.js`, and persistent per-section how-to demos on `docs.weaveforge.org`.

## [1.0.2] - 2026-12-30

Desktop (`v1.0.2`), Android (`android-v1.0.2`), and iOS (`ios-v1.0.2`) aligned to `1.0.2` (Python SDK unchanged).

### Desktop & Web
- **Added:** Direct **Obsidian community plugin compatibility** in `@weaveforge/mod-api` (`Plugin`, `PluginSettingTab`, `Setting`, `Modal`, `Notice`, `ItemView`, `Vault`, `MetadataCache`, `Workspace`, `Keymap`, `@codemirror/*`, commands, status bar items, code block processors, and `loadData`/`saveData`), bridged to WeaveForge's live file-open and vault-change events with persisted route resolution.
- **Added:** Top-level **Settings → Mods & plugins** section using native `<EntityCard>` and `<Chip>` primitives, built-in community catalog with source filter (`All | WeaveForge | Obsidian`), 1-click **Install & enable** confirmation popup, CORS-free `/api/github-mod` GitHub release proxy with allowlisted redirect following in `apps/shell`, and in-app **Configure** modals for Obsidian plugin settings.
- **Changed:** Chromeless desktop window on Windows and Linux — removed the full-width top menu bar in favour of a clean 28px top drag lane with a soft floating `− □ ×` caption pill, restored the **WeaveForge** brand logo at the top of the sidebar with the project switcher and compact account button at the bottom, and positioned fullscreen exit controls safely below the close button.
- **Changed:** Unified Borderless (Soft) surfaces across cards, buttons, dropdowns (`--card-clay` onset/lift/inset), recessed Continue tiles and chips (`--well-clay` / `--chip-well`), soft sidebar edge, strengthened dark-mode pressed bottom catch-light, and inline `Papers | Notes` tabs in the Library header title slot.
- **Fixed:** Settings horizontal overflow on `.add-form` grid tracks and `.settings-body .jump-to-meta` helper paragraphs; Recent log hover highlight corners; `build-demo-app.mjs` placeholder data/realtime env vars for `docs.weaveforge.org`.

## [1.0.1] - 2026-12-29

Desktop (`v1.0.1`), Python SDK (`py-v1.0.1`), Android (`android-v1.0.1`), and iOS (`ios-v1.0.1`) aligned to `1.0.1`.

### Desktop & Web
- **Added:** Universal Mod API (`@weaveforge/mod-api`) with direct CRUD across every workspace domain (`papers`, `notes`, `canvases`, `readingLists`, `relations`, `experiments`, `plan`, `logbook`, `report`, `tags`, `projects`, `search`, `workspace`), reactive lifecycle events (`api.events`), mod theme registration (`api.themes`), permission-checked `api.network.fetch`, new UI extension slots (`registerDetailSection`, `registerPaletteProvider`, `registerStatusBarItem`, `openModal`, `navigate`, `toast`), plain-English permission badges in **Settings → Mods**, and `?install=owner/repo` handoff for `mods.weaveforge.org`.
- **Added:** Built-in multi-source literature search across OpenAlex, Semantic Scholar, and arXiv directly in the unified **Add or discover papers** dialog (auto-detecting DOI/arXiv/URL vs. live text search) and via the `Ctrl+K` command palette (**Search literature for “…”**). Results deduplicate across sources, mark papers already **In library**, filter by year and open-access PDF, sort by relevance/citations/newest, expand abstracts/TL;DR, support **Add**, **Add & Read**, inline **Cited by / References** exploration before adding, and **Open publisher page** / **Drop PDF** for paywalled papers.
- **Added:** Extended `/api/arxiv` in `wf-relay` to support `search_query` alongside `id_list`.
- **Fixed:** PDF wet-ink strokes now render live while drawing (added `ResizeObserver` + pre-stroke canvas/viewport sync and raised `.pdf-reader-ink-pen` above the annotation/margin layers).
- **Fixed:** Cross-page PDF highlights no longer pick up page container or writing-margin wrapper rects; selection rects are extracted strictly from intersecting text nodes inside each page's text layer and clamped to page bounds.
- **Fixed:** Tightened the desktop sidebar footer spacing and styled the Git sync status indicator cleanly without wasted bottom space.
- **Changed:** Pitch page now reads its release version automatically from `package.json`, fixes Python SDK examples, shortcuts, storage/sharing architecture claims, and self-hosting commands, and highlights `1.0.x` features.
- **Docs:** Updated all stale `docs/using/` pages (Settings surfaces/VS Code themes, Getting Started/Projects navigation, Desktop/iOS sideloading, Canvas Insert menu, Dashboard Customize/Reset, Review Queue keyboard triage, Git tabs, Experiments SDK auto-discovery, Papers multi-source discovery, Notes/Workspaces/Ink/Reader, Plan, Reports, Logbook, Organisations, Supervision, Sharing, Release Notices, and Sync).

## [1.0.0] - 2026-12-25

Desktop (`v1.0.0`), Python SDK (`py-v1.0.0`), Android (`android-v1.0.0`), iOS (`ios-v1.0.0`), and workspace plugins aligned to `1.0.0`.

### Desktop & Web
- **Security:** Configured a strict Tauri Content Security Policy in `apps/shell/tauri.conf.json`; hardened desktop Overleaf Git, Mattermost, vault-choice, and `wf-store` Git credential host validation; sanitized URL schemes and inline CSS in Markdown/reader/report views; switched `apps/shell` local HTTP reads to incremental bounded buffering; added 120s timeout, `redirect: "error"`, and JSON-RPC batch support to the `weaveforge-research` MCP bridge.
- **Performance & Memory:** Split optional WASM features (`onenote`, `ink`, `reader`, `graph`, `vector-index`), switched ink WASM/packers/colour-mapping hot paths to direct typed slices and pre-cache lookups, moved Overleaf session restore off the synchronous desktop startup path, batched PostgREST SDK metric queries on the relay, raised the relay container memory limit, and eliminated redundant vault reads and buffer copies.
- **UI, Themes & Accessibility:** Fixed z-index/portal stacking for colour menus, context menus, reader reference popovers, modals, graph drawers, and session-expired overlays; fixed dark/brutal/CRT theme contrast for avatars, sync indicators, danger buttons, and Android widget controls; fixed mobile responsive wrapping and 44px touch targets; upgraded user-docs site steps, search palette (`<dialog>`), and `inert` navigation drawer.
- **Correctness & Reliability:** Fixed space-containing note paths in open-tab workspace guards, fixed `mirrorWorkspace` base-digest updates and reading-list cycle guards, added race/unmount guards across async web hooks and mod reloads, cleared all ESLint warnings, and fixed Windows `check:oci-infra` and `workspaceMcpTools()` (31 tools).
- **Removed:** The web "Install 0.9.7 first." gate; offline sync (notes are plain files in the workspace folder); server-stored API keys, Overleaf Git links, and `/api/sdk/projects` (410 Gone); legacy calendar links.
- **Changed:** On desktop and without an account, the database client refuses personal tables locally while organisation, sharing, and live-share rows reach the server; adding a lab member sends an email invite; Overleaf sessions last 24 hours; error messages use fixed safe text without echoing raw upstream bodies.
- **Note:** Desktop `1.0.0` installers ship for Windows (x64 and arm64) without Authenticode signing; iOS `1.0.0` ships as an unsigned `.ipa` for sideloading.

### Python SDK
- **Added:** Reads `~/.weaveforge/mcp.json` written by the desktop app's Connect panel so scripts reach the local API without pasting a token.
- **Changed:** Removed unused `supabase` core dependency; batched `Run.log_metrics` under one lock/timestamp/mirror call; streamed metric uploads in 5,000-row chunks; guarded non-finite (`NaN`/`Inf`) metric values and non-dict `mcp.json`; fixed mutation rollback on save failures and path-traversal validation on artifact uploads.

### Android & iOS
- **Fixed:** Multi-touch stylus timestamp indexing and palm-to-stylus transition in the Android ink overlay; dark-mode widget button and light-mode error contrast; iOS external scheme handling (`mailto`/`tel`/`sms`) in `createWebViewWith`; release tag vs version validation in `android.yml` and `ios.yml`.

## [0.9.15] - 2026-12-20

### Desktop
- **Changed:** Everything that belongs to one project now lives in its folder: project settings in `<project>/.weaveforge/settings.json`, library pins in `<project>/.weaveforge/library-pins.json`, and share keys and shared-copy history in `<project>/.weaveforge/local/` (never committed to Git). Older workspace settings move in the first time each project opens. Sign-in, Overleaf, trash and the AI log stay workspace-wide. See [Projects](docs/using/projects.md).
- **Changed:** PDFium is the one PDF engine outside Overleaf: the reader's pages, text layer, find, links and bookmarks all come from it, and highlights keep their shape. PDFium loads only when a PDF page is drawn.
- **Changed:** Code blocks in notes are coloured by CodeMirror's highlighter instead of Shiki, with the same token colours.
- **Changed:** The CRT scanlines and vignette are drawn into one small canvas instead of a window-sized gradient, and around ink pages as small canvases. The glass holds no memory under other themes or with scanlines off.
- **Changed:** The freeform canvas is an ink board: the same ink bar, pens, highlighter, eraser, lasso, wet ink, zoom and undo as an ink page, on one large page. Strokes live in `<name>.canvas.ink/`; older canvas strokes move there once.
- **Changed:** Search uses a Rust BM25+ index instead of MiniSearch, and colour maths uses a Rust port of culori.
- **Fixed:** Overleaf images keep their own quote style when their urls are rebased.
- **Fixed:** The workspace folder's real path is cached without a crash path.
- **Fixed:** Closing the graph frees its canvases.
- **Fixed:** Saving a file marks cached screens stale instead of deleting them, so switching routes stays fast while they reload in the background.
- **Changed:** AI review reads proposal files together instead of one after another.
- **Changed:** The PDF reader stays at six painting layers.
- **Fixed:** Old workspace-level Library pins move only into their own project when it opens.
- **Fixed:** Papers missing their created or updated date sort last instead of crashing the Added and Edited sorts.

## [0.9.14] - 2026-12-19

### Desktop
- **Changed:** Every ink note is one seamless sheet; page breaks show as helper lines over the ink, and pages appear only when you print or save a PDF.
- **Changed:** An ink note's header lives in `ink.json` beside its strokes, and its text is written as one column with no page markers.
- **Changed:** Files are no longer named by ids. Stroke pages are `page-<n>`, pictures are `image-<n>` beside their note, and old id-named pages, pictures, PDFs and `.ink` folders are renamed, moved beside their note, or sent to the trash once their contents are safe elsewhere.
- **Added:** Copy ink strokes as a picture (300 dpi) that pastes back as strokes; paste from a right-click or a long press.
- **Fixed:** Ink stays at its place on the page after scrolling, figure lines and edits near a page edge; figures are no longer duplicated.
- **Fixed:** A lasso selection ends at any press that does not drag it, scrolls with the page, and its Delete shows as the bin icon.
- **Fixed:** The note header counts the words you just typed, not "0 words".
- **Fixed:** CRLF notes no longer make conflict copies or "Folder changed" reloads.
- **Fixed:** Offline with a cached acceptance, the app starts.
- **Fixed:** A new project with a deleted project's name starts on the default graph settings, so unlinked items are hidden again.
- **Fixed:** A saved log entry clears the new-entry draft, and its pasted pictures move beside it.
- **Changed:** PDF pages show as images and static ink pages as SVG, using fewer GPU layers; the analysis worker ends 30 s after its last request.

## [0.9.13] - 2026-12-14

### Desktop
- **Added:** Turn modules on and off in Settings, pick a preset, and combine views.
- **Added:** Mods. Settings → Mods installs one from a folder or GitHub; community mods run only after you allow them. Mods can add pages, toolbar buttons, Home cards, side panels, themes, shortcuts, importers and exporters.
- **Changed:** New look across Home, the header and nav, Lists, Papers, Notes, Graph, Experiments, Plan, Wiki, Log, Overleaf and AI review, on desktop and phone.
- **Changed:** Every button follows one standard: three sizes, one focus ring, one motion, danger as a red tone, and at least 44px under a finger.
- **Changed:** Flowing ink notes grow as you write.
- **Fixed:** CRT scanlines show over menus and popovers opened over an ink page.
- **Fixed:** Icons stay inside their buttons at every button size.
- **Fixed:** The note bar's mode switch and Focus sit at its right end.
- **Fixed:** Reader page jumps scroll only the reader, not the window.
- **Fixed:** Markdown reads backslash escapes literally, as Obsidian does.

## [0.9.12] - 2026-12-10

### Desktop
- **Added:** Share notes and papers from a files workspace. The other person gets a shared copy over the relay; you see their edits there and bring them in, with history. View-only links work too.
- **Added:** Comments live in the shared copy. Experiments share as read-only snapshots.
- **Added:** Project cards show progress and a recent activity feed.
- **Changed:** Sync merges text into blocks three ways and lets you pick when both sides changed the same part.
- **Changed:** Supervision follows the lab tree, not the role. The team list shows the hierarchy.
- **Changed:** Titles, milestones, check-ins, run results and comments all render Markdown the same way.
- **Changed:** Ink outlines, the stroke index and selection run in Rust.
- **Fixed:** The dashboard no longer freezes when the window grows past phone width.
- **Fixed:** The colour menu's wheel follows the theme.

## [0.9.11] - 2026-12-07

### Desktop
- **Fixed:** In the CRT theme the print preview shows the scanlines across the whole window, with no gap over the page.
- **Fixed:** The print preview of a note with ink scrolls smoothly. The ink prints at about 317 dpi instead of 508.
- **Fixed:** Overleaf's formatting toolbar follows the app's theme instead of staying white.
- **Fixed:** Overleaf's Download PDF button saves the PDF.
- **Changed:** Connect GitHub lets you name the repository. Left empty, it reuses the repository you already sync to, or one named `<your GitHub name>-weaveforge`, which it makes if it does not exist.
- **Fixed:** Small cursive no longer kinks on pens that send each sample twice.
- **Fixed:** Opening or switching notes no longer flashes the page at full size before it fits the pane.
- **Fixed:** Quitting from the menu or the Dock, and Windows shutting down, restarting or signing out, save your last edit first. Edits are also written when the window loses focus.
- **Fixed:** Moving a project folder never replaces a file that is already there.
- **Fixed:** On macOS and Linux, a save is on disk under its new name before it is reported done, so a power cut right after cannot lose it.
- **Fixed:** When both sides of a sync changed the same ink page, "Keep both" keeps the other side as a new page of the note.
- **Fixed:** Runs the Python SDK logged while the app was closed are written into your workspace when the app opens signed in.
- **Fixed:** A `project.json` or id map that cannot be read is left as it is instead of overwritten.
- **Fixed:** Canvas files are named by the same rule as notes, so a title like `con` or one ending in a dot makes a valid file.
- **Fixed:** The AI audit log keeps every entry when two are saved at once.
- **Fixed:** When the keychain cannot be read, syncing with a remote stops with the keychain's error instead of running without your token.
- **Fixed:** Files changed outside the app are picked up after a burst of changes too large for the folder watcher.
- **Fixed:** If Connect cannot write the client file and cannot take back the new token, it tells you to revoke the token in Access tokens.
- **Fixed:** An experiment in a files workspace opens instead of showing "not found", and its header no longer shows a cut-off path as its run id.
- **Changed:** Comment boxes on file-backed items say comments are not available yet, instead of showing a server error. Comments on shared items are unchanged.

### Server
- **Fixed:** Deleting your account also removes your access tokens, share links, shared documents and grants, and your profile on the server.
- **Added:** Self-hosted relays can set `BLOB_VIEW_ORIGIN` to fix the base URL of signed file links.
- **Not yet:** The server's personal-table removal is held and is not applied in 0.9.11. Its prerequisites (RELAY-PORT released, 0165 run for a full release cycle, a pg_dump) are not met. Release notes for it are omitted until it is applied.

## [0.9.10] - 2026-12-02

Desktop (`v0.9.10`). Python SDK stays on 0.7.1; Android stays on 0.9.7; iOS stays on 0.8.0.

### Desktop
- **Fixed:** CRT scanlines show over every open pane, with several tabs or a split view too.
- **Fixed:** Deleting a note, paper or run moves the cards once instead of two or three times.
- **Fixed:** A note's conflict copy is a note of its own, `<name> (conflict YYYY-MM-DD).note.md`, and gets its own copy of the note's ink.
- **Fixed:** Files without an id are indexed by their path again, so lookups, lists and the relations graph see them.
- **Fixed:** "What's new" in the update notice shows the release notes.
- **Changed:** Live Preview (the eye button) works in every Markdown editor: headings are sized, markers are hidden, pipe tables, `$$` maths and inline maths render, and `[[Note]]` links show without brackets. The line or block under the cursor stays raw.
- **Changed:** The document toolbar on record pages has the same frame as the page under it.
- **Changed:** A grey rule separates line numbers from text, and code blocks follow the theme instead of white.
- **Added:** The side panel on note, paper and experiment pages folds away to widen the editor.

## [0.9.9] - 2026-12-02

Desktop (`v0.9.9`). Python SDK stays on 0.7.1; Android stays on 0.9.7; iOS stays on 0.8.0.

### Desktop
- **Fixed:** Ink follows the pen without wobble. Each pen sample is drawn once, slow strokes are smoothed along the path, and pen pressure is averaged over 2 mm so a stroke's width stays even.
- **Fixed:** No more flashing tails while writing: the OS ink presenter and the browser's predicted samples are off by default, and switches saved on by older builds are ignored.
- **Fixed:** CRT scanlines show over the whole app again, around ink canvases too.
- **Changed:** Item files carry no ids. A file's path is its identity; `weaveforge-id` is removed from item files when the workspace opens, and exported markdown folders have no ids.
- **Changed:** Same-name files are named `Title 2`, `Title 3` everywhere, and every conflict copy is named `<name> (conflict YYYY-MM-DD)`.
- **Fixed:** Merging duplicate papers works on two files that share an id.
- **Fixed:** Legacy `.ink.md` ink notes are listed again and keep their strokes; deleting a note also moves its hidden `.ink.md` twin to the trash.
- **Added:** "What's new" in the update notice.
- **Added:** Reader, editor, papers and explorer improvements: add all related papers at once, row menus, type-ahead, page-break markers with page numbers in ink and PDFs, and Ctrl+Shift+. toggles a quote.
- **Changed:** Faster and lighter: tabs stay alive, the graph reuses its last layout, search is debounced, the file index updates in place, zoomed PDF pages are capped so they never go blank, and the WebView trims its memory when you stop typing or writing.
- **Fixed:** In local mode the header offers Sign in, not Sign out. Deleting an annotation is confirmed in-app.
- **Removed:** SQLite and the PGlite helpers are gone from the app.

## [0.9.8] - 2026-12-01

Desktop (`v0.9.8`). Python SDK stays on 0.7.1; Android stays on 0.9.7; iOS stays on 0.8.0.
Your data is already in your workspace folder from 0.9.7. Update to 0.9.7 first: 0.9.8 does not move old database data itself.

### Desktop
- **Changed:** Device passwords and tokens live only in the OS keychain, never in a file.
- **Changed:** The no-account copy of your data runs on the workspace files, not the local database.
- **Removed:** The 0.9.7 local Postgres sync modules are removed from the shared core.
- **Removed:** The "Start fresh" local-database recovery, the 0.9.7 install gate and old-database detection.
- **Fixed:** Deleting a note moves its `.md` and its `.inkb` ink file to the workspace trash folder, and a deleted note is no longer offered again on import. 0.9.6 listed this fix, but in 0.9.6 a deleted note's file stayed in place; it is fixed now.
- **Fixed:** Ink cannot be drawn until the workspace has a folder, so strokes are never kept only in memory.
- **Fixed:** Renaming a note rewrites the `[[links]]` that point to it, leaving links inside code alone; any note it could not update is named in a message.
- **Added:** Settings shows which repository the workspace backs up to, with a link to it.
- **Fixed:** The privacy notice now says where your data really goes: your files on your device and in your workspace folder are the source of truth, GitHub holds a copy when GitHub sync is on, and the server holds only what you share and your lab's organisation data. It no longer claims encryption WeaveForge does not do, and says that the text of a PDF you opened can reach the AI when papers are an allowed source.
- **Changed:** The workspace opens from the last load's snapshot and refreshes from the files after, so it shows in about 200 ms instead of about 900 ms. The Rust core's `.wasm` is kept in the browser cache between opens.
- **Added:** Share a note from your workspace folder. The share key sits in the note's `weaveforge-share` property, so a rename or move keeps the share, and everyone with access edits the note live over the relay while your file stays the real copy. Removing the last person ends their access; edits they made that you have not opened yet still reach your file. See [Sharing](docs/using/sharing.md).
- **Changed:** Notes, milestones, papers and ink without a `weaveforge-id` are known by their path, and a note's parent is an Obsidian `[[Name]]` link.
- **Changed:** Every top-level folder of the workspace is a project, and renaming a project moves its files to the new folder.
- **Fixed:** Folder sync only commits the files, since they are the store, and no longer rewrites them in the old `slug--id` layout. Edits made outside the app show up live and are committed with the rest.
- **Fixed:** A second file with the same id no longer turns typing into conflict copies.
- **Fixed:** Ink corners are measured over distance, so a fast stroke keeps its sharp corners; PDF wet ink stays on the page until the stroke is saved.
- **Fixed:** The note editor opens when you are signed out, and member and comment reads without an account answer locally instead of failing.
- **Removed:** The database-era rows in Settings → Workspace.
- **Changed:** Faster reader (zoom rescales the text layer, off-screen pages start empty), quick open, search and long read-only notes, and less memory in the background.
- **Added:** Markdown notes have a visual editing mode beside the code view.
- **Changed:** The freeform page toolbar uses the same ink bar as notes and PDFs, with a "More" menu for the rest.
- **Fixed:** Merged duplicate papers no longer come back after a restart.
- **Fixed:** Opening the app straight onto a paper no longer says "Cannot open this source" while the folder reconnects, and the privacy notice no longer shows again on every start.
- **Added:** A PDFium page renderer for the PDF reader, off by default. Turn it on with the `pdfEngine` flag.
- **Added:** Notes others share with you over the relay show under Shared with me. They open read-only, titled "Shared note" until opened.

## [0.9.7] - 2026-11-23

Desktop (`v0.9.7`). Python SDK stays on 0.7.1; iOS stays on 0.8.0. Android (`0.9.7`) stores its data as files too, with no local database; sharing and organisations use the server only.
Your notes, papers, ink and other work now live as normal files in your workspace folder, not in the app's internal database. Nothing is deleted automatically.

### Desktop
- **Changed:** Your data moves from the app's internal database into your workspace folder as ordinary files. You can open, back up and sync them yourself.
- **Changed:** A workspace folder is now required. Choose a folder for your workspace before you start working.
- **Changed:** The first time you open 0.9.7, a one-time upgrade screen shows progress, then a report: how many items moved for each kind, any conflict copies, and where the backup is.
- **Safe:** Nothing is deleted automatically. Your old data stays where it is, and a backup is saved in `.weaveforge/migration-0.9.7/` in your workspace.
- **Added:** A "Remove old data" button appears only after the move is verified. Nothing is removed until you press it.
- **Changed:** Sharing and organisations stay on the WeaveForge server. Everything else stays in your folder. Signed out, the app works fully and sharing is off.
- **Changed:** Passwords and tokens are kept in your operating system's keychain, never in a file. On Linux, install a keyring that provides Secret Service first, for example `sudo apt install gnome-keyring`.
- **Changed:** Deleted files go to the `.weaveforge/trash` folder in your workspace instead of being erased, so a delete can be undone by moving the file back.

## [0.9.6] - 2026-11-21

Desktop (`v0.9.6`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.
This release is the fixes from a full code review. Nothing new to learn; things that could lose work or get stuck no longer do.

### Desktop
- **Fixed:** Zotero sync never deletes a paper whose item is still in your library, including after switching collections.
- **Fixed:** Annotations edited while a Zotero push is running stay queued and sync on the next push.
- **Fixed:** A note property whose value holds a line break is kept instead of vanishing on the next open.
- **Fixed:** A child note with the same title as its parent no longer overwrites it.
- **Fixed:** Importing a file can no longer overwrite another note.
- **Fixed:** Deleting a note moves it to the workspace trash folder.
- **Fixed:** Ink drawn on a PDF stops cleanly when the pen leaves the page, and the overlay follows the current tool.
- **Fixed:** The reader no longer deletes PDFs from your workspace when it frees memory.
- **Fixed:** Search no longer shows results from an old index, and recovers when its worker crashes.
- **Fixed:** Many smaller fixes in the reader, papers, reading lists, report, sharing, settings and tabs: errors now say what failed, and late responses no longer land on the wrong item.
- **Security:** Error reports and the desktop log hide tokens and home folder paths, and secrets are never written into workspace files.

## [0.9.5] - 2026-11-20

Desktop (`v0.9.5`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.
0.9.4 was not published on its own; its sync-safety fixes ship in this release.

### Desktop
- **Changed:** Ink uses one renderer with smoother, sharper strokes and steady line width. The classic and WebGL renderers are gone.
- **Changed:** Every note can take ink. Ink is stored next to the note under the same name and moves with it when you rename the note in the app.
- **Changed:** Each quick colour keeps its own pen width, and ink colours follow the theme.
- **Changed:** Renaming a project copies its folder; the old folder is never removed.
- **Changed:** Your workspace folder gets a file layout for papers, annotations, reading lists and settings. The app still reads from its local database for now.
- **Added:** `[[Wiki links]]` in notes show as links in the editor and open the linked note from Read view.
- **Added:** Print this note: every page, one A4 sheet each. In a split view, print uses the focused pane.
- **Added:** Toolbar colours and other workspace preferences are saved in the workspace `settings.json`.
- **Added:** Ink save status in the status bar, and a message over the page when ink cannot load or save.
- **Changed:** Only one copy of the app runs at a time; opening it again brings the open window forward.
- **Fixed:** Importing a folder keeps each item's identity, so re-importing does not create duplicates.
- **Fixed:** Folder sync never removes or overwrites your files when a file is renamed outside the app.
- **Fixed:** A refused write keeps your copy and no longer leaves a phantom conflict file.
- **Fixed:** Strokes no longer break at a page edge, are no longer lost when you leave the page mid-stroke, and a palm touch no longer leaves a stray mark.
- **Fixed:** A failed restore puts your previous data back; "Start fresh" survives a reopen.
- **Fixed:** Pinning two annotations at once no longer drops one.
- **Fixed:** The explorer panel keeps the width you drag it to after a restart.
- **Fixed:** Moving data out of 0.9.2 now also carries comments without a paper and annotation pins.
- **Removed:** The one-time copy of 0.8 (Electron) data at startup.
- **Security:** Next.js 16.4.5.

## [0.9.4] - 2026-11-19

Desktop (`v0.9.4`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Fixed:** Folder sync never deletes a file, and never overwrites an existing file unless you edited that item in the app in the same session.
- **Fixed:** A file that cannot be read is never overwritten by sync.
- **Changed:** The 0.8 to 0.9 database import is removed. Your old 0.8 database and files are not touched.

## [0.9.3] - 2026-11-18

Desktop (`v0.9.3`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Fixed:** Your 0.8 data now shows straight after it is brought over, including all projects, instead of an empty workspace.
- **Fixed:** A large 0.8 database is brought over in parts, without per-table conflicts.
- **Fixed:** Pop-ups and side panels no longer cover the title bar and menu.
- **Added:** Rename a project from its card menu; its workspace folder follows the new name.
- **Fixed:** Connecting GitHub finishes reliably, and the sync status dot shows what sync is doing.
- **Fixed:** The document toolbar refits after focus and wraps instead of clipping.
- **Fixed:** Overleaf errors show the HTTP status and the server's message.
- **Fixed:** Ink recognition no longer opens a console window on Windows.
- **Added:** Press Ctrl+V in the PDF reader to place a copied image on the page.
- **Changed:** OneNote import accepts files up to 512 MiB.

## [0.9.2] - 2026-11-17

Desktop (`v0.9.2`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Added:** Connect your own GitHub account with one click, and sync your workspace to a repository you own.

## [0.9.1] - 2026-11-16

Desktop (`v0.9.1`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Fixed:** Updating from 0.8 keeps your data. 0.9.0 refused to open a 0.8 database and asked you to install 0.9 first; 0.9.1 brings the 0.8 data over itself on first open and never changes the old folder.
- **Fixed:** Google sign-in on the desktop app.
- **Fixed:** The installer is branded WeaveForge, and the taskbar icon shows.
- **Fixed:** Ink works on Windows on ARM.
- **Fixed:** The home header and the workspace picker.
- **Fixed:** The start-up error screen no longer cuts its text off on the right.
- **Added:** Updates install with one click.
- **Added:** Freeform pages with ink, pictures and undo; import and export Excalidraw drawings.
- **Changed:** The logo has no tile or background and follows the theme.
- **Changed:** Lower memory use, faster start-up and steadier sync.

## [0.9.0] - 2026-11-16

Desktop (`v0.9.0`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Changed:** The app's core logic (data access, sync, search, ink, import and export) now runs in a Rust core shared by every platform. Behaviour is the same; it is faster and uses less memory.
- **Added:** After an update, a one-time notice says what changed. Dismissing it hides it on all your devices.
- **Added:** Real folders in the workspace, a unified toolbar and buttons, and workspace keyboard shortcuts.
- **Added:** Git file sync, Overleaf git sync and an Overleaf workshop.
- **Added:** Diagrams in notes.
- **Changed:** A refreshed design across screens, with clearer feedback.
- **Changed:** Smoother ink: steadier strokes, no jitter on reload, and an eraser that removes one stroke at a time on papers.
- **Changed:** Lower memory use at start-up and while idle.
- **Changed:** Going back to the workspace from another screen is instant: open documents stay as they were, with no reload.
- **Fixed:** Security hardening across storage, sharing, sign-in tokens, settings secrets and database access.
- **Fixed:** Many reader, markdown, search, sync and dashboard bugs.
- **Fixed:** The workspace opens without waiting on Overleaf, and restored tabs open with their notes instead of loading twice.
- **Note:** Data still in the old local database is imported on first start; that importer is removed in the next release.

## [0.8.14] - 2026-10-16

Desktop (`v0.8.14`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Changed:** Ink keeps one constant width per tool, with no pressure or speed taper, and no longer restyles when the pen lifts.
- **Changed:** PDF ink uses the same pen pipeline as notes, so a stroke on a paper looks the same as one on a note.
- **Fixed:** Finger scroll on a note works again after tapping an image and then the page.
- **Fixed:** A pen double-click outside an image no longer selects the image.
- **Added:** V toggles cursor mode on a note, where the pen does not draw.
- **Fixed:** The Recognise label in the ink bar no longer wraps.

## [0.8.13] - 2026-10-15

Desktop (`v0.8.13`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Added:** The PDF reader zooms with the mouse wheel and trackpad pinch.
- **Added:** Highlights can cross page boundaries.
- **Fixed:** Papers and other screens recover when a local query fails, instead of every later query failing with "current transaction is aborted".
- **Fixed:** Rows created offline that already exist on the server merge into the server row instead of failing to sync with 409/23503.
- **Changed:** When sync would delete local edits, the change waits in Sync issues for you to decide instead of being applied.
- **Fixed:** Workspace folder Check and Review report the same changes.
- **Fixed:** Writing the workspace folder with nothing new no longer adds a git commit, and commit messages count notes, not the local database.
- **Fixed:** Folder history commits papers with long Windows paths, keeps the local database out of git, and says why when a commit fails.
- **Added:** Settings shows the workspace folder's git history when it opens.

## [0.8.12] - 2026-10-14

Desktop (`v0.8.12`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Changed:** The PDF reader toolbar organizes into a two-line layout on narrow viewports with drawing tools on the bottom row and document controls on the top row; wide screens display a single-line bar with a vertical divider.
- **Fixed:** The full-screen focus button in the PDF reader is anchored to the right-most edge of the toolbar.
- **Fixed:** Local database connections automatically recover from aborted transactions.
- **Fixed:** Delete account works in the desktop app: the shell relays both confirmation steps to the server instead of answering with its 404 page.
- **Fixed:** Joining a lab no longer stalls, and the delete-account confirmation code arrives.
- **Fixed:** Accepting the privacy notice no longer leaves you stuck at it when your lab data fails to load.
- **Fixed:** A selection that crosses lines no longer paints its highlight twice.
- **Added:** Zotero annotations sync both ways with the app's own annotations.
- **Fixed:** Checkbox checkmarks are centred.

## [0.8.11] - 2026-10-10

Desktop (`v0.8.11`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Added:** Settings has a Connect panel for Claude, Cursor, VS Code, Gemini and Codex: it writes a scoped token and hands each client its install link or config for the app's local MCP server, with no cloud relay in between.
- **Fixed:** Long notes no longer go blank past the fold in Edit.
- **Fixed:** The Notes side preview follows paste, undo and remote edits.
- **Changed:** A single click on a reader text box shows its Delete popover; a double click edits it.
- **Fixed:** Erasing the last ink stroke on a Notes page removes the stored page, so it stays empty after reload.
- **Changed:** Graph node and label sizes follow the zoom with bounds, and labels sit clear of their node.
- **Changed:** Page transitions are on by default, in calm, reactive and CRT tiers, or off.
- **Changed:** Every control shares hover, press, focus and disabled states from the design system.
- **Fixed:** The loading screen's TIP label is centred.

## [0.8.10] - 2026-10-09

Desktop (`v0.8.10`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Changed:** The reader palette replaces the tool switch and colour menu: pick a tool and one of five quick colours in one strip.
- **Changed:** Tapping a mark in the reader opens a popover with its kind, colour swatches, Delete and its comment.
- **Fixed:** One tap or click off a selection in the reader clears it and its create bar.
- **Changed:** Plan dependency chips are pills; linked ones lift and carry an arrow, external ones are dashed.
- **Changed:** The Back button is a square box with the same lift and press as other buttons.
- **Changed:** Buttons share one lift, press and shadow motion across themes.
- **Fixed:** Graph nodes and their outlines stay in proportion when zoomed in, instead of outgrowing the node.
- **Changed:** With reactive motion on, detail pages slide in and back out, and tab switches cross-fade.

## [0.8.9] - 2026-10-08

Desktop (`v0.8.9`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Changed:** Mattermost sign-in opens the server's own login page in a window, so SSO servers work and the app never handles a password.
- **Fixed:** Mattermost posts reach institution-hosted servers that send no CORS headers.
- **Changed:** Notes and the reader share one ink engine for pen, eraser, lasso and the page edge.
- **Fixed:** The eraser cursor stays while the pen's back tip hovers after erasing.
- **Fixed:** Undo of a deleted reader mark brings back the same mark, not a copy.
- **Changed:** The reader has one Fit button and a padded page counter.
- **Changed:** The updater and uninstaller use the setup window's art.

## [0.8.8] - 2026-10-08

Desktop (`v0.8.8`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **Fixed:** The app no longer opens and closes in a loop when the local database fails to open.
- **Fixed:** The local database is locked, so a second copy of the app cannot open it and set it aside.
- **Fixed:** Recovery restores only a backup that opens, falling back to older ones.
- **Fixed:** Mattermost sign-in in the desktop app no longer fails with a 404.

## [0.8.7] - 2026-10-08

Desktop (`v0.8.7`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **New:** Collapsed navigation rail shows icons only.
- **New:** Reader highlights the figure or equation a link points to.
- **New:** Lab switcher in the account menu for people in more than one lab.
- **New:** Mattermost sign-in goes through a server route.
- **Fixed:** Reader citation popups, a single-row toolbar, and the references tab link.
- **Fixed:** Find overlay and citation spans in the reader.
- **Fixed:** WeaveForge Dev keeps its own workspace pointer, so it never opens the main app's folder.
- **Security:** Mattermost sign-in refuses private and internal server addresses.

## [py-0.7.1] - 2026-10-05

Python SDK (`py-v0.7.1`).

### Python SDK
- **Fixed:** `.jpg` and `.jpeg` figures upload with an image content type.

## [0.8.6] - 2026-10-07

Desktop (`v0.8.6`). Python SDK stays on 0.7.1; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **New:** Bounded node and typography zoom scaling in relations force graph canvas, preventing node ballooning and preserving link visibility.
- **New:** Reading lists as concept hub nodes in the relation graph (`includeListsAsConcepts`), linking member papers and notes.
- **New:** Reorganized graph settings drawer into clean tabs (Filters, Appearance, Physics, Actions) with compact relation type toggle chips and presets.
- **New:** Unified `Menu`, `MenuItem`, and `SubmenuFlyout` components with viewport collision detection flipping menus left and up when close to screen boundaries.
- **New:** Draggable ink toolbar in paper reader focus mode with complete border styling and accessible options menu.
- **Fixed:** Paper reader highlight text selection accuracy preventing over-selection when confirming highlights.
- **Fixed:** Compact paper rotation button, paper citation click-through navigation, and sidebar panel switching.
- **Fixed:** Milestone dependency pill label resolution.
- **Fixed:** Local unpinning and deletion of shared entities across plan, papers, notes, experiments, reading lists, and reports.

## [0.8.5] - 2026-10-04

Desktop (`v0.8.5`). Python SDK stays on 0.7.0; Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **New:** Metric chart cards with axes, tooltips, smoothing and per-run toggles, in a zoomable grid.
- **New:** PNG and JPG figures are pushed as WebP; SVG stays as is.
- **Fixed:** Metrics and artifacts from SDK runs now reach the server; metrics are pushed from a queue of changed series.
- **Fixed:** A pulled change that will not apply is held and retried instead of stopping sync.
- **Fixed:** An unsent local copy that clashes with the server's copy no longer blocks sync.
- **Fixed:** The app never falls back to its own database while a workspace folder is chosen, and clears junk files before opening it.
- **Fixed:** Deleting a project removes its workspace folder.
- **Fixed:** The app no longer treats its own writes to the workspace folder as outside edits, imports only notes from it, and "Check for changes" no longer lists unchanged rows.

## [0.8.4] - 2026-10-04

Desktop (`v0.8.4`) and Python SDK (`py-v0.7.0`). Android stays on 0.8.2; iOS stays on 0.8.0.

### Desktop
- **New:** Local API tokens get their own permissions and an expiry date; revoking one asks first.
- **New:** The local API accepts artifact uploads from the SDK and keeps them on this computer.
- **New:** Experiment images open in a full-screen viewer with zoom, pan and arrow keys.
- **New:** An experiment's result note can be edited in place.
- **Fixed:** Metric history is read from both ends, so long runs show their latest points.
- **Fixed:** The image viewer toolbar is no longer hidden under the window controls.
- **Fixed:** The PDF reader uses the full window width instead of a 1200px column.

### Python SDK
- **New:** `track(run_id=...)` reruns the same experiment in place, keeping its creation date and result note and clearing old curves. `update=False` keeps creating a new experiment each time.

## [0.8.3] - 2026-10-02

Desktop (`v0.8.3`). Android stays on 0.8.2 (its shell loads the web app); iOS stays on 0.8.0.

### Desktop
- **New:** Choose which events post to Mattermost (daily and weekly log entries, new milestones, milestone status changes, new-citation alerts), all off until switched on.
- **New:** Send every Mattermost event to the default channel, or give each event its own channel.
- **New:** New logbook entries post to Mattermost when that event is on.
- **Fixed:** Dropdowns inside a settings dialog open above the dialog instead of behind it.

## [0.8.2] - 2026-10-02

Desktop (`v0.8.2`) and Android (`android-v0.8.2`). iOS stays on 0.8.0.

### Desktop
- **Fixed:** Reconnecting the workspace folder no longer lists every note the app just wrote as changed outside WeaveForge, and folder events no longer count as edits.
- **Fixed:** Tagging the same paper with the same tag on two devices before either synced no longer shows a sync conflict.
- **Fixed:** Notes and paper tags no longer fail to sync because a server-computed column was sent; screening decisions made before sign-in now sync.
- **New:** Delete a project from the project list, with a confirmation dialog.
- **Changed:** The same paper can sit in several projects.
- **Fixed:** The workspace folder settings explain that each project writes its own subfolder instead of saying no project is open.
- **Fixed:** The delete button text is readable on the dark theme.

### Android
- Rebuilt on 0.8.2; the shell loads the updated web app.

## [0.8.1] - 2026-10-01

Desktop (`v0.8.1`). Android and iOS stay on 0.8.0: their shells load the web app, which needs no change.

### Desktop
- **Paper tags sync:** tags put on a paper now sync between desktop devices and the server, including removals. Removing a tag and adding it back before a sync goes up as one change.
- **Changed:** The app icon is now a solid tile in the theme colours, cream on a light taskbar and dark on a dark one, so it reads at taskbar size.


## [0.8.0] - 2026-10-01

Desktop (`v0.8.0`), Android (`android-v0.8.0`) and iOS (`ios-v0.8.0`). The Python SDK keeps its own numbers.

### Desktop
- **One file per platform:** Windows ships one installer per chip (`WeaveForge-0.8.0-Windows-x64-Installer.exe`, `…-arm64-Installer.exe`), macOS one universal `WeaveForge-0.8.0-macOS.dmg` (Intel and Apple silicon), Linux one AppImage.
- **Changed:** The app icon is now a solid tile in the theme colours, cream on a light taskbar and dark on a dark one, so it reads at taskbar size.

- **Taskbar icon:** on Windows the window icon follows the taskbar theme (cream mark on a dark taskbar); the default icon is outlined so it reads on either.
- **Sync:** hardened conflict resolution and a redesigned conflict screen.
- **UI:** card tint on every theme, nav highlight, modal outlines.

### Android
- **One APK:** the native app (`WeaveForge-0.8.0-Android.apk`) is the only Android release; the TWA wrapper is no longer published.
- **Smoother scrolling:** Papers and other long lists no longer stall and jump mid-scroll on phones.

### iOS
- **New:** WKWebView shell (`apps/ios`), released as one unsigned `WeaveForge-0.8.0-iOS.ipa` for sideloading.

## [0.7.5] - 2026-10-01

Desktop (`v0.7.5`) and Android (`android-v0.7.5`). The Python SDK keeps its own numbers.

### Desktop
- **Packaging robustness:** Bundled transparent high-resolution 512px icon rendered directly from the brand vector emblem (`weave_forge.svg`), ensuring reliable installer compilation across Windows, macOS, and Linux.
- **Changed:** The app icon is now a solid tile in the theme colours, cream on a light taskbar and dark on a dark one, so it reads at taskbar size.

- **Rollback stability:** Verified full parity across desktop shell and in-app updater with the restored clean UI and mobile scroll fixes.

### Android
- **Version alignment:** Synchronized native Android ink app (`org.weaveforge.ink`) and TWA web wrapper (`app.weaveforge.twa`) to version `0.7.5` (version code `10`).
- **OAuth & icon fixes:** Carried forward Google OAuth 2FA WebView fixes and clean transparent vector iconography.

## [0.7.4] - 2026-10-01

Desktop (`v0.7.4`). The Python SDK and Android keep their own numbers.

### Changed
- **Restored clean UI:** Rolled back UI styling to the v0.7.2 baseline, removing intrusive scrollbar overlays, bulky card wraps, and sticky layout quirks across editor, papers, entity cards, and navigation.
- **Pitch hero headline:** Updated pitch copy to *"Never lose the thread between your papers, experiments, and writing."*

### Fixed
- **Papers page mobile scroll:** Eliminated horizontal scroll jitter and touch gesture interception on mobile touchscreens without altering desktop card columns or layout.
- **Brand iconography:** Standardized web app and manifest icons on the official transparent vector emblem (`weave_forge.svg`).

## [0.7.3] - 2026-09-30

Desktop (`v0.7.3`). The Python SDK and Android keep their own numbers.

### Added
- **Continuous sync & robust background loop:** Added persistent background syncing that continuously flushes pending changes when signed in and saves workspace edits with debouncing.
- **Git-style 3-way conflict resolution:** Folder import and sync now feature git-style diff inspections, hunk resolution, and manual conflict marker (`<<<<<<<`, `=======`, `>>>>>>>`) insertion directly into conflicting files.
- **Offline change comparison and adoption:** Robust handling of offline work when signing in, comparing local changes against server state across all synced tables and preventing destructive overwrite.

### Fixed
- **Android Google Sign-In & CORS:** Allowed OAuth navigation flow by cleaning WebView user agent tokens, broadened allowed host permissions, and directed database retrieval to `https://api.weaveforge.org`.
- **Android App Icon:** Replaced placeholder icon with the official WeaveForge emblem with transparent background across all adaptive icon mipmaps and vectors.
- **Boundary gate DRY import:** Fixed inline type imports in `folder-import-apply.ts` to satisfy `check:dry` architectural boundaries.

## [0.7.2] - 2026-09-29

Desktop (`v0.7.2`). The Python SDK and Android keep their own numbers.

### Fixed
- **A device is synced only by the account that owns it.** A window signed in as
  somebody else - or signed out - went on pumping the local outbox, pushing the
  adopting account's rows under whichever session was to hand and failing every
  one of them. Only the owning account drives the device now; any other window
  reads the server and leaves the local copy alone.
- **A workspace whose only work is notes is no longer adopted without asking.**
  The check that decides whether a device may be merged into an account silently
  looked at projects and papers only, so a local history of notes, experiments or
  reading lists answered "nothing of its own" and was absorbed into the account.
  It now counts every synced table that carries an owner, read from the sync
  registry rather than listed by hand.

## [0.7.1] - 2026-09-29

Desktop (`v0.7.1`). The Python SDK and Android keep their own numbers.

### Fixed
- **The installed app was reading the wrong database.** The 0.7.0 installers
  were built without `NEXT_PUBLIC_DATA_URL`, so every request went to the
  sign-in project's REST endpoint, whose schema stops at migration 0111:
  `column vault_pages.pinned does not exist`, `report_sections.updated_at`
  missing, `ensure_user_provisioned` a 404, and every write refused by row-level
  security — which read as ten separate bugs and an empty workspace. The release
  workflow bakes the data and realtime URLs into every installer now, and
  refuses to publish an export that does not name them.
- **"New milestone" opened a box, not a form.** The Plan screen's button
  produced a modal whose entire contents were one bordered choice card; it opens
  the form, and "share plan" moved into the header beside it.

### Changed
- **A new setup window.** The installer's left half is the sign-in screen's —
  brand, headline, the three status cards, the foot line — in the app's own CRT
  palette, with the cards at the source's angles and their offsets scaled for a
  248px column. The progress bar is one solid colour rather than a diagonal
  fill, the window opens on the theme's felt instead of flashing the old dark
  base, and the NSIS sidebar art is re-rendered from its source to match.
- "Papers, notes and experiments, woven into one space." replaces "…woven into
  one thesis." on the sign-in screen, in the installer and in its sidebar art.

## [0.7.0] - 2026-09-29

Desktop (`v0.7.0`) and Android (`android-v7`, version code 7). The Python SDK
keeps its own number.

### Added
- **A new look on every screen.** The neo-brutalist ("Poster") design covers
  every page, the reader and ink notes, with one shared screen header, filters,
  view switch, dialog shell and card, a tint picker, and phone layouts. The
  desktop window has its own title bar, menus and icon.
- **Local-first desktop.** Work happens on the local copy and syncs in the
  background; attachments and notes open offline.
- **Ink notes.** Pen, handwriting recognition, figures, markdown on the sheet,
  focus mode, quick colours and print preview.
- **A reader that follows citations.** Scholar-style citation links, a reference
  popover and references tab, a pen rail, and PDF analysis.
- **AI suggestions you approve.** The local MCP server's `suggest_*` tools write
  drafts to the workspace instead of changing anything; the AI review page shows
  each as a card to approve or reject. The MCP endpoint and token are shown
  under Settings → AI.
- **A sharing hub** in the account menu: what you share, and what is shared with
  you as a supervisor.
- **Deadlines** as a calendar feed and a widget on the Windows wallpaper.
- Pinned notes, anchored comments on notes, each experiment as one node in the
  graph, and when each report section was last edited.
- A demo workspace with offline PDF fetch.
- A themed Windows installer, and a free macOS `.dmg` that shows a notice when
  an update is out.
- Installable iPad web app with an offline page.

### Fixed
- A row the server's policy refuses no longer halts the sync queue.
- Related papers and other places show names instead of raw ids.
- "Open in reader" from the citation popover no longer opens a black window.
- The local Zotero read imports papers, not only annotations.
- A refused origin no longer reports the network as down, and a lost sign-in
  says "sign in to sync" instead of showing permission errors.
- Search by meaning downloads its model on the web again.
- The Linux build has a usable icon; borderless mode and reactive motion cover
  every control.
- Findings from the September code and design audits.

### Android
- The phone layout follows the new design: sections, a reader pill, settings
  search, and reader controls that fold instead of scrolling sideways.
- Nothing on a phone-width screen overflows sideways any more.
- The native ink app gains a deadlines widget for the home screen.
- The `android-v7` tag builds, signs and attaches both apps: the TWA and the
  native ink app (`weaveforge-ink.apk` / `.aab`, from `apps/android`).

### Notes
- Installers are still not code-signed. The only integrity check on an update
  is the SHA-512 in `latest.yml`, served from the same release.

## [0.6.0] - 2026-08-28

### Added
- **The desktop app runs with no account and no network.** It ships a local
  Postgres (PGlite) the page reaches over IPC, so a fresh install opens straight
  into a workspace. Screens that need a server are left out of the offline
  build, the persisted screen cache reports its real age, and the AI provider
  key is kept in the OS keychain rather than a file.
- **Sync, when you ask for it.** An ordered, idempotent outbox on the device and
  a watermark on the change feed; a three-way merge per field, with the
  conflicts that survive it shown rather than silently resolved. Local work done
  before signing in can be adopted into an account once. The opt-in is offered
  once and afterwards only from Settings, and each device states what it keeps
  offline and the ceiling it keeps it under.
- **The vault folder is a folder.** A workspace can live in a directory on disk
  with git, a local HTTP surface, and a local MCP server over it, so other tools
  can read and write the same notes. Zotero on this computer is read directly,
  annotations included, without going through the web API.
- **Systematic review screening, with PRISMA.** Two reviewers screen title and
  abstract, then full text, independently; every reviewer's answer is visible,
  and the counts are derived from those answers rather than stored. The PRISMA
  figure is TikZ you can paste into a report, and the packages it needs are
  loaded only when something uses them.
- **Bibliography checks, a local LaTeX compile, offline semantic search, and a
  wider MCP surface**, completing the six-item plan in
  `docs/internal/future-work/plan-2026-08-six-items.md`.
- **Self-installing updates and a real window menu** on the desktop, with the
  update check reading the repository's releases and ignoring the Android tags.
- **Collaborative editing actually works, and now covers vault notes.** Two
  people can edit the same note or logbook entry at once, with peer cursors and
  presence. It had never run: `crdt_updates` was empty because the editor closed
  itself before anyone could type, and the socket died on the first send. Notes
  keep wikilink and `@cite` completion, find-in-note and undo — co-editing a note
  is the same editor with a shared document behind it, not a plainer one. See
  [Collaborative editing](docs/using/collaborative-editing.md).

### Changed
- The desktop app is served from inside the window instead of loading a remote
  page.
- Releases are cut per track: `vX.Y.Z` builds and publishes the desktop
  installers with the feed the in-app updater reads, and the Python SDK moves to
  `py-vX.Y.Z`. Until now no workflow built a desktop release at all, so an
  installed copy had nothing newer to find.

### Fixed
- **The logbook's Edit button appeared to do nothing.** The form opened and shut
  in the same frame: the editor flushed a save on teardown, and the save handler
  closed the form. Autosave no longer closes anything, and a save must differ
  from what the server last had.
- **Notes and log entries doubled their text on every reopen.** The document was
  seeded with the row's body before the CRDT log was replayed, and seeded again
  by every client that opened it. The seed is now built from a document pinned to
  one client id, so it is byte-identical everywhere and deduplicates itself, and
  it only applies to a document with no history.
- **No update ever reached the other window.** `realtime-js` binary-encodes every
  broadcast push, and the self-hosted Realtime answers that frame kind by closing
  the whole websocket — taking the project-wide cache-invalidation channel with
  it — while every `phx_join` still reported `SUBSCRIBED`. Outgoing frames are
  pinned to Phoenix's plain-JSON tuple.
- **Closing a collaborative editor discarded the last few seconds of typing from
  the shared history.** `destroy()` set its `destroyed` flag before persisting,
  and the persist path skips when that flag is set, so the closing flush wrote
  nothing; reopening replayed a log that was behind. Found by a regression test.
- **First sign-in on a new browser hung on "Preparing your workspace…".** The
  startup bundle is single-flighted, so the second caller joined the in-flight
  promise and its `onDecision` callback never fired, leaving the disclaimer gate
  unready for ever. The gate is now also resolved from the settled bundle.
- **Zotero imported PDF attachments as papers.** The sync read `/items`, which
  returns attachments and child notes, and only checked that an item had a title
  — so "Preprint PDF" and "Snapshot" arrived as bibliography entries, duplicating
  their own parents because an attachment's URL yields a versioned arXiv id. It
  reads `/items/top` now. A one-off prune script (since removed) cleared the
  rows already written.
- **Sign out could sit below the bottom of the sidebar, unreachable.** Nothing
  inside the fixed-height nav could scroll. The links scroll now and the account
  block stays pinned. The block also lost its GitHub link and a duplicate
  Projects control.

### Changed
- **`experiment_metrics` costs a tenth of what it did.** It is the only table
  that grows without bound, so it alone decides when the 50 GB volume fills.
  Measured on the live database: 448.7 B/point before, 130.9 after the schema
  narrowed (migration `0114`), 22.5 after settled points are packed into arrays
  (`0115`). Metric series are also downsampled on write — every point below step
  10,000, then halving per octave — which makes a run's footprint logarithmic in
  its length rather than linear. See
  [the plan](docs/internal/future-work/metrics-storage-plan.md).
- **Zotero syncs in a fraction of the time.** Page reads use `Total-Results` to
  fetch offsets in parallel instead of walking them one at a time, and the
  attachment, annotation and note passes run together. Measured against a mock
  at 250 ms latency with 3,000 annotations: 10.3 s → 2.4 s.

## [0.5.2] - 2026-07-30

### Fixed
- **Navigation no longer wedges after opening the Papers tab.** Paper card
  thumbnails passed a freshly built array to `useDecryptedObjectUrls` on every
  render, and the hook's effect depended on that array's identity rather than
  its contents. Because the effect sets state, each run triggered the next — an
  unbounded fetch loop across every visible card. It saturated the browser's
  per-host connection pool, so the router's request for the next route never got
  a slot and navigation silently timed out. The hook now keys on the path
  contents alone, so no caller can reintroduce this.
- **Rotation lock is respected in the Android app.** The TWA declared
  `orientation: any`, which maps to Android's `SCREEN_ORIENTATION_FULL_SENSOR` —
  a value that overrides the user's rotation lock by design. It is now
  `default`, which defers to the system setting.
- **Tapping a rounded control no longer flashes a square.** Chrome on Android
  derives its tap highlight from an element's border-box rects, before the
  `border-radius` clip applies. The platform overlay is disabled and replaced
  with a press tint on the element itself, which the radius does clip.

### Changed
- **List cards are readable at a glance on a phone.** Tags, metric chips and git
  chips are capped at three per card on one line with a `+N` overflow; notes,
  papers and experiment result notes show their opening lines instead of a bare
  title; and preview text shares a row with the thumbnails rather than stacking
  above them.

### Added
- **A React hook test harness** for the `node:test` runner, with regression
  coverage for the effect-dependency bug above.

## [0.5.1] - 2026-07-30

### Added
- **Live Zotero annotation write-back** (`ZoteroApiAnnotationWriteBack`).
  Creates carry a `Zotero-Write-Token` so a retried request cannot duplicate a
  highlight; updates carry `If-Unmodified-Since-Version`, so an annotation
  edited in Zotero since the last sync comes back as a conflict instead of
  being overwritten. Results are reported per annotation, so one rejected item
  does not fail the batch. Dry-run remains the default and a separate entry
  point. No UI action triggers a live push yet.

### Changed
- One changelog for the whole project. The Python SDK ships from the same
  repository tag as the web app, so the separate SDK history only invited the
  two to drift; pre-0.5.0 SDK releases are archived in
  [`docs/internal/reports/changelog-sdk-legacy.md`](docs/internal/reports/changelog-sdk-legacy.md).
- `docs/building/release.md` now describes a single project release covering the web
  app, core, schema, and SDK, and lists all four version files that must move
  together — the omission that made the 0.5.0 PyPI publish fail.

### Fixed
- Annotation edits (colour, comment, tags) applied immediately instead of
  waiting for the write to return, matching create and delete. A failed edit
  rolls back to the previous value.
- **Android: the app pointed at the previous domain.** Its trusted scope was
  `my-weaveforge-web.vercel.app`, which now redirects — a trusted web
  activity that navigates off its own origin drops out of full-screen and shows
  a URL bar. Host, scope, icons, and web manifest URL all now point at
  `weaveforge.vercel.app`.
- Reader chrome was two independently wrapping bars; on a 360px phone they
  broke into four rows and took ~190px before any document appeared. Now one
  panel of grouped controls that scrolls rather than wraps, at ~100px.
- Highlights waited for the write round-trip before appearing.
- The PDF byte cache never populated: it fetched the publisher directly, which
  CORS blocks for every host the source ladder can resolve.

### Performance
- Each route now loads only its own screen. Every route previously shipped all
  fifteen, reporting 486 kB of first-load JavaScript with 178 B of its own
  code; it is now 94.4 kB.
- The member directory is cached like every other repository. Five screens
  await it before rendering, and it was refetched on each — it is the slowest
  query the app makes (~1.8s against the live database, where everything else
  is ~220ms). Client-side navigation now issues no repeat reads.
- Migration `0111` makes the constant half of the `profiles` policy's
  `lab_root` comparison an InitPlan instead of re-evaluating it per row, and
  indexes the column the recursion walks. **Apply with `supabase db push`.**

## [0.5.0] - 2026-07-29

### Added
- **In-app PDF reader and annotation layer.** The reader was previously a
  provenance-verification pane: a fixed 135% zoom, no controls, no text layer,
  no annotations. It is now a research surface.
  - **Viewport controls** — fit-width by default (the page finally fits the
    window), fit-page, zoom, rotate, page jump, and keyboard navigation.
  - **Text layer** — the document is selectable, copyable, and searchable, with
    an in-document find bar and a PDF outline sidebar.
  - **Zotero annotations render in the page**, projected from PDF user space
    (bottom-left origin) with a filterable sidebar. All six Zotero types are
    supported: highlight, underline, note, image, ink, text.
  - **Local annotations** (migration `0110`, `reader_annotations`) — create,
    edit, tag, colour, and pin to a report section. Stored separately from
    `papers.metadata` so a Zotero re-sync cannot destroy user work.
  - **Split view** against a report section or vault note, annotation
    backlinks, an activity log, and dark-mode PDF rendering.
  - **Source ladder wired** — browser byte cache (IndexedDB), then open-access
    resolution, then WebDAV. Previously implemented and called by nothing.
  - **Zotero write-back** conflict maths and a dry-run client. Live mutation of
    a real library is deliberately not enabled; the dry-run client refuses to
    go live.
- **Bibliography scope** for the Overleaf export: emit every paper in the
  library, or only those cited in the report.
- Playwright coverage for the reader, and a live-database RLS test for
  `reader_annotations`.

### Fixed
- Ink annotations and page-crossing highlights never rendered: the anchor
  strategy required `rects`, but ink carries only `paths` and a page-break tail
  only `nextPageRects`, and neither has a quote to fall back to.
- Stored geometry was painted without checking it belonged to the file on
  screen. The content-hash gate existed but was never wired end to end, so it
  always took its "trust everything" branch; ink bypassed it entirely.
- Highlighting part of a text run stored the rect for the *whole* run, so
  selecting one word covered its neighbours.
- Dropdowns in the reader were unusable by keyboard — arrows, `+`/`-`, and `r`
  were captured as viewport shortcuts before the control saw them.
- Local annotations were permanently marked `pending` write-back, a state a
  row with no Zotero counterpart can never clear. Fixed in both the Supabase
  and self-hosted Postgres providers, which had drifted apart.
- Annotations from a previously opened paper stayed on screen over the next
  paper's PDF, at the old paper's coordinates.
- The PDF byte cache never populated: it fetched the publisher directly, which
  CORS blocks for every host the ladder can resolve, and swallowed the error.
- Every page's annotation overlay scanned the whole annotation list, making
  render cost O(pages x annotations).
- The reader's page-number field could not be cleared, so editing it by
  backspacing was impossible.
- Zoom buttons had no accessible name, announcing only "plus" and "minus".
- `migration 0109`: a missing `updated_at` trigger on
  `annotation_quotation_types`, and a policy that let published lab snapshots
  be edited.
- Overleaf/BibTeX export: fields are escaped, `url` and `doi` are emitted
  verbatim, and entry shape follows the publication type — removing a class of
  biber warnings.
- Root `test-results/` and `.design-sync` were no longer ignored by git.
- `wall_time` from epoch/`datetime` sources is normalized to ISO so wandb curve
  inserts don't fail against the `timestamptz` column.

### Also in this first tagged release

The web application shipped continuously on `main` before 0.5.0, so the
following landed earlier but had never been carried in a tagged release.

- **Collaboration / sharing** (`shares` + `comments`, migration `0018`): share a
  milestone, experiment, report section, reading list, or paper — or all of a
  type — with people in your lab, via a searchable, role-filtered multi-select.
  Each share is view or comment (sharer's choice); recipients see items under a
  **Shared with me** screen and can leave feedback where granted. Writes stay
  owner-only. Graph screen tightened (fit-to-view + one controls box) and a
  consistent `?` help affordance replaced heading subtitles.
- **Python SDK (`weaveforge`)** for experiment tracking: a decorator-first
  API (`@track_experiment` / `with track()`), a `Run` handle for metrics,
  figures, and artifacts, and a composition root that authenticates with
  email/password so RLS applies.
- **Pluggable sync sources** (`MetricSource` / `ArtifactSource` + registry):
  built-in `matplotlib`, `tensorboard`, and `wandb`, installable as extras;
  bring-your-own sources register without SDK edits.
- **Framework callbacks** for PyTorch Lightning and Keras.
- **Training curves** in the dashboard: `experiment_metrics` table (migration
  `0016`), read side in the web app, per-experiment charts, and a **compare**
  view (sortable runs table + overlaid curves).
- **Artifacts** rendered in the dashboard (figure thumbnails + links);
  `experiment-artifacts` storage bucket (migration `0017`).
- **Thesis linking**: experiments can reference a related paper from the SDK and
  surface it in the UI.
- CLI (`weaveforge list / import-tb / import-wandb`).
- Project OSS hygiene: `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue/PR templates,
  `CHANGELOG.md`, and a Python CI job (pytest + ruff + mypy).

[Unreleased]: https://github.com/Satwik-Miyyapuram/weaveforge/compare/v0.7.5...HEAD
[0.7.5]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.7.5
[0.7.4]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.7.4
[0.7.3]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.7.3
[0.7.2]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.7.2
[0.7.0]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.7.0
[0.6.0]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.6.0
[0.5.1]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.5.1
[0.5.0]: https://github.com/Satwik-Miyyapuram/weaveforge/releases/tag/v0.5.0
