# Testing, for agents

Every change is proven before it is reported: a test that fails without it, or numbers and a screenshot from the running app.

## 0. Tiers: run cheap gates first

Only tiers that compile Rust or run a full suite wait for the build lock (`%TEMP%\wf-build-lock\owner.txt`). Fix all failures in one tier before moving to the next.

| Tier | What | Lock | Command |
| --- | --- | --- | --- |
| 0 | eslint, `tsgo` typecheck, every `check:boundaries` gate, `check:docs`, `cargo fmt --check` | no | `npm run preflight` (~70 s; `WF_PREFLIGHT_JOBS=1` uses less RAM) |
| 1 | Scoped unit tests | no | `node ./scripts/run-tests.mjs src/features/<name>` in `apps/web`; `cargo test -p <crate> -j1` |
| 2 | clippy, cargo build, full suite, pre-push hook | yes | `npm run check:pre-push`, `npm run check:rust -- --local` |
| 3 | WeaveForge Dev refresh + desktop E2E suite (§3–4) | yes | Once per batch, after all code changes are in |

- Typecheck uses `tsgo` (`@typescript/native-preview`); do not switch back to `tsc`.
- `apps/web/scripts/run-tests.mjs` runs one test file at a time (`WF_TEST_CONCURRENCY` overrides) to stay under 1 GB RAM. Never leave a test run behind; kill it if stopped.
- Push only after Tier 0 is green.

## 1. Unit tests and typecheck

Rust bindings, the WASM package (`packages/wf-wasm/pkg`), and the docs map are generated, not committed. On a fresh clone or worktree run `npm ci && npm run generate` first; `apps/shell`'s `build.rs` bundles the bridge with esbuild, so `npm ci` also comes before any shell `cargo` command.

| Area | Test | Typecheck |
| --- | --- | --- |
| `packages/core` | `npm run test:core` | `npm run typecheck --workspace @weaveforge/core` |
| `apps/web` | `npm run test:web` | `npm run typecheck --workspace @weaveforge/web` |
| `apps/shell` bridge | `npm run test:bridge` | — |
| All workspaces | — | `npm run typecheck` |

Single file or test examples:

```bash
cd apps/shell && cargo test --lib launch::
cd packages/core && node --import tsx --test test/features/reader/references.test.ts
npm run test:web -- --test-name-pattern "find overlay"
```

- Tests mirror source (`packages/core/test/` follows `src/`; web tests live in a `test/` folder beside each feature).
- Bug fixes add the test that would have caught the bug, verified once against the old code to see it fail.
- Web integration/e2e (`test:integration:web`, `test:e2e`) need credentials or a browser install; run only when touching that layer.

## 2. Web previews

`.claude/launch.json` defines the dev servers (`web`, `web-desktop-mode`, `web-prod`, `web-worktree`, `pitch-export`, `plan-preview`). Use them via your preview tool when available, or start the configured command directly and stop it when done. Good for layout/CSS only; verify desktop shell behavior (`app://` routes, file system) in WeaveForge Dev below.

## 3. Desktop: WeaveForge Dev

The user's installed **WeaveForge** holds their real workspace. Never kill, reinstall, drive, or point tests at it. Test only in a side-by-side **WeaveForge Dev** build (`tauri.dev.json`: productName `WeaveForge Dev`, identifier `dev.weaveforge.desktop.dev`), opened on a new or demo project. Sign-in loopback port `53682` logs `EADDRINUSE` while the main app runs; harmless for local checks.

### First full build

Never run a Tauri build without `--config tauri.dev.json` on this machine.

```powershell
cd apps\shell; node scripts/build-web.mjs; cd ..\..
cd apps\shell; npm run tauri -- build --no-bundle --config tauri.dev.json
```

Copy `target\release\weaveforge-shell.exe` into `<out>`, and `apps\shell\dist\web` to `<out>\web`. Release builds read the MCP bridge from `<out>\app\weaveforge-mcp.mjs` (debug builds read the repo when `WF_DEV_REPO` is set; see `apps/shell/tauri.bundle.json`). Run the exe unbundled with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`; page origin is `https://app.localhost`.

### Refresh only what changed

```powershell
node scripts/dev-refresh.mjs --out <dev folder>            # auto: web, shell, or both
node scripts/dev-refresh.mjs --out <dev folder> --dry-run  # preview build plan
node scripts/dev-refresh.mjs --out <dev folder> --web      # force one part (or --shell)
```

- Web-only changes reuse `apps/web/.next-desktop` and reload Dev over CDP (no `cargo`).
- Shell changes do an incremental release build with `--config tauri.dev.json` (close Dev first so the exe is unlocked).
- Stamps `<out>\.dev-refresh.json` and refuses the installed app's folder.

### Desktop E2E suite

`apps/web/e2e-desktop` attaches to running WeaveForge Dev over CDP (port `9223`). Run once per batch after `dev-refresh`:

```powershell
cd apps\web; npm run test:e2e:desktop
```

- For a subset, **keep the config**: `npx playwright test -c playwright.desktop.config.ts ink notes` (runs one worker; without it specs run in parallel on the single Dev page and break each other).
- `sweep.spec.ts` walks routes, explorer kinds, themes, window sizes, and safe controls (`DENY` skips destructive/sync actions), checking console/page errors, error text, stray scrollbars, overflow, broken images, long tasks, slow opens, tab switches (`WF_SWEEP_TAB_MS`, 300 ms), and layer budgets (`.agents/ui-layers.md`). Report: `test-results/desktop-sweep/`.
- Knobs: `WF_SWEEP_ROUTES`, `WF_SWEEP_PER_KIND`, `WF_SWEEP_MAX_CLICKS`, `WF_SWEEP_LONG_MS`, `WF_SWEEP_SLOW_MS`, `WF_SWEEP_TAB_MS`, `WF_SWEEP_CLICKS=0`.
- Startup call budgets: `WF_E2E_READ_BUDGET` (800), `WF_E2E_LIST_BUDGET` (150), `WF_E2E_STAT_BUDGET` (300).
- Flow specs: `startup`, `notes`, `ink`, `projects` (helpers in `apps/web/e2e-desktop/dev-app.ts`).
- When a user finds a desktop bug the sweep missed, add a class-level check in `apps/web/e2e-desktop/sweep-checks.ts` first.

## 4. Drive Dev over CDP & measure

Targets are at `http://127.0.0.1:9223/json` (`type === "page"`). Copy the reusable `cdp.mjs` helper from [skills/weaveforge-verify/references/cdp-helper.md](skills/weaveforge-verify/references/cdp-helper.md) into your scratchpad (not the repo).

Repo perf scripts (Dev running):
- `node scripts/perf/memory.mjs` — JS heap, wasm, DOM, canvases, workers, WebView2 + shell working set and private bytes (plus private total).
- `node scripts/perf/budget.mjs [--idle]` — checks `.agents/ui-layers.md` budgets (exits 1 on violation).

CDP conventions:
- Wrap `run()` bodies in `String.raw` so regexes/backslashes survive.
- Navigate with `location.href = "app://weaveforge/<route>/?..."` (static export routes end in `/`).
- Test widths via `Emulation.setDeviceMetricsOverride` (`deviceScaleFactor: 1`, `mobile: false`), then `Emulation.clearDeviceMetricsOverride`.
- Back layout claims with `getBoundingClientRect()` / `getComputedStyle()` numbers, not screenshots alone.
- Offline reader shows "Load PDF…"; click it and wait for `.pdf-reader-page`.
- Drags use `Input.dispatchMouseEvent` (`mousePressed`, `mouseMoved` with `buttons: 1`, `mouseReleased`); keyboard uses `Input.dispatchKeyEvent` (`modifiers: 2` for Ctrl).
- Read React state via `__reactFiber$*` → `memoizedProps`.
- Ignore two expected `Uncaught (in promise)` errors from the collab provider's `destroy()` when leaving Edit mode offline.

## 5. Report

Include exact script outputs (counts, rects, before/after), attach screenshots when visual, and state which checks ran vs were skipped.
