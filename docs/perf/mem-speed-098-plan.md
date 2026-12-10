# WeaveForge 0.9.8: memory and speed plan (for second opinions)

Date: 2026-11-30. Build: WeaveForge Dev at `7c6bd5fdc` (branch `test/098-e2e`, draft PR #727). Windows 11, WebView2.

Each number is tagged:
- **[M]** measured this session;
- **[E]** an estimate that must be measured before anyone relies on it;
- **[U]** reported by the user, not measured.

**Status:** all measurements are done; no code has changed. Execution waits for approval of this plan.
**Owner's decisions so far:** the work lands **before the 0.9.8 tag**, and the tag waits until the targets are hit. Keep-alive of 2 screens is approved. The boot "picture" (snapshot splash) is rejected.

---

## Targets

| Target | Metric | Now [M] | Gap |
|---|---|---|---|
| Total memory <300 MB | private bytes, all 7 processes, dashboard 25 s after a warm launch, median of 5 | **312.5** | **−12.5** |
| Renderer + GPU <200 MB | same | **226.7** | **−26.7** |
| Everything else <90 MB | same | 80.3 | met |
| Tab switch <100 ms | click → route changed → 2 frames (or screen content mark, whichever is later), desktop | Graph **370–384**; Notes/Papers/Home 79–117; the rest 34–74 | Graph −280; three screens at the edge |
| Dashboard interactive <1.0 s | launch → dashboard content mark, median of 5 | **1133** (cold disk cache 1858) | −133 |

---

## 1. Private vs working set, in plain words

- **Private** = memory that belongs to that process alone. If the process closed, the computer gets exactly this back. Task Manager's "Memory" column is close to this.
- **Working set** = the RAM pages the process is touching right now. It includes **shared** pages, such as the Chromium DLL code. All 7 WebView2/app processes use the same DLLs, so the working set counts those shared pages **7 times**. Adding the working sets therefore overstates the real cost.
- Minimizing the window makes Windows trim the working set, so the number drops. Private stays the same, because the memory is still owned, just paged out.
- **This is why the numbers looked like they jumped.** The 0.9.8 report's "202/222 MB" was the working set **while minimized**. "543/593 MB" was the working set **with the window open**. Private with the window open is **312.5**. Nothing grew; three different rulers were used.

**Recommendation:** use **private** as the target metric. Keep reporting the working set next to it.

---

## 2. What 0.9.8 promised, and what it delivered

Source: `docs/plans/current/handoff-2026-11-27-098-mem/README.md` §2 and its status table.

| 0.9.8 item | Target | Delivered | Met? |
|---|---|---|---|
| Composited layers | reader ≤6, other screens ≤8 | budget test in place (`scripts/lib/ui-budget.mjs`) | yes |
| Renderer `cc/tile_memory` | <30 MB | test limit set to 40 MB (reader 55) at dpr 1.5. Measured **31.9–58.3** (table §3) | **no** |
| GPU `gpu/shared_images` | <50 MB | 11.1–12.5 [M] | yes |
| **Dev idle total** | **<220 MB private** | the test checks **working set while minimized** <250 | **no.** Open-window private is 312.5 |
| A3–A5 layers, C7/7a lists, D9/9a/9b idle release | fewer layers, DOM, idle memory | done | yes |
| 6 / 6b PDF canvases + PDFium | GPU down | done; desktop default | yes |
| D8 trim heap + lazy-load heavy bundles | heap down | audit only, no code change | partly |
| Boot restore | — | 6–9 s → 480 ms to vault shown | done |
| Tab switch | e2e limit 300 ms | desktop <300 | met against 300, **not** against 100 |
| JS code cache | — | flagged, not fixed: WebView2 serves 0/88 JS files from its code cache | **no** |

The 0.9.8 report should have said the 220 MB target was missed. That is corrected here and in the report (T5).

---

## 3. Memory measurements [M]

### 3a. Warm launch, dashboard, 25 s, 5 runs (private MB)

| Process | Median | Range | Working set (median) |
|---|---|---|---|
| renderer (the app) | 127.4 | — | 191.3 |
| GPU | 99.3 | 57.7–123.6 (noisy) | 131.1 |
| browser | 42.9 | — | 140.1 |
| network service | 14.2 | — | — |
| storage service | 10.9 | — | — |
| weaveforge-shell (Rust) | 9.5 | — | — |
| crashpad | 2.8 | — | — |
| **Total** | **312.5** | 263.9–333.1 | 587.1 |

Per run totals: 312.5, 319.5, 303.3, 263.9, 333.1. Other: JS heap 33 MB, 246 DOM nodes.

### 3b. Per screen, project open (private MB)

Reached in-app by page reload, 8 s settle. The "TracingService" process (10–12 MB) is the measuring tool itself and is left out.

| Screen | Renderer | GPU | R+GPU | JS heap | WASM | DOM | Other |
|---|---|---|---|---|---|---|---|
| dashboard | 102.8 | 113.9 | 216.7 | 14.0 | 1.8 | 266 | |
| notes | 110.8 | 123.1 | 233.9 | 14.1 | 1.8 | 924 | |
| papers | 132.0 | 164.1 | 296.1 | 16.4 | 2.2 | 3528 | |
| reader | **258.7** | 138.6 | **397.3** | 17.5 | 3.4 + 17.8 (PDFium) | 1494 | pdf.js worker heap 14.8 (still loaded for the text layer); canvases 4.1 |
| canvas | 183.2 | 158.4 | 341.6 | 38.3 | 9.4 | 372 | |
| dashboard again | 143.2 | 127.3 | 270.5 | 13.9 | 1.8 | 266 | renderer does not drop back (+40 vs first) |

The other processes stay flat on every screen: browser 44–48, network 14–15, storage 11–12, shell 11.5–13.6.

### 3c. Biggest allocators (Chromium memory-infra dump, MB)

| Screen | Renderer: tile | malloc | blink_gc | v8 | partition_alloc | GPU: cc/resource | shared_images | skia | unattributed GPU* |
|---|---|---|---|---|---|---|---|---|---|
| dashboard | 31.9 | 39.0 | 13.4 | 15.5 | 13.3 | 15.8 | 11.1 | 8.7 | ≈70 |
| notes | 37.8 | 41.8 | 16.5 | 16.1 | 14.4 | 15.8 | 11.1 | 9.1 | ≈78 |
| papers | 37.8 | 37.1 | 22.9 | 18.1 | 15.0 | 15.8 | 11.1 | 0.9 | ≈128 |
| reader | 58.3 | 55.4 | 41.9 | 27.0 | 53.2 | 2.7 | 12.5 | 15.6 | ≈100 |
| canvas | 51.3 | 47.0 | 34.5 | 40.6 | 16.5 | 21.9 | 11.1 | 26.5 | ≈90 |

\* GPU private minus everything the dump names. This is driver / ANGLE / D3D memory that Chromium does not attribute. It is the **largest single block** and the noisiest (57.7–123.6 across runs).

**What this says:**
1. **GPU unattributed ≈70–128 MB** is the biggest lever and the least understood. It must be tested by experiment (M7), not reasoned about.
2. **Tile memory** (raster tiles of what is on screen, plus a margin) is 32–58 MB. The 0.9.8 target of 30 is missed on every screen.
3. **Renderer malloc** of 37–55 MB is not JS (the JS heap is 14–38). It is Blink/layout/style memory, which grows with DOM size and CSS.
4. Going back to the dashboard leaves the renderer +40 MB higher. That is memory not released after a heavy screen.

### 3d. Memory work items

Gap: renderer + GPU −26.7 MB, total −12.5 MB, both on the dashboard. Every item is measured on its own (3 runs before and after); an item that does not help is reverted.

| # | Item | Where | Expected | Risk |
|---|---|---|---|---|
| M0 | Breakdown (§3a–3c) | — | **done** | — |
| M6 | **Tile memory cut.** Lower the raster margin and tile budget: Chromium flags through WebView2 `AdditionalBrowserArguments` (e.g. a smaller `--max-tiles-for-interest-area` / `--num-raster-threads=1`), and remove remaining large painted areas (full-height backgrounds, `will-change`, big shadows) found by a layer audit per screen | shell args + web CSS | −10 to −25 renderer [E] | fast scroll may show checkerboard for one frame; must be checked in Dev by eye and by the e2e |
| M7 | **GPU driver memory.** Test one at a time, 3 runs each: (a) `--disable-gpu-rasterization` (raster on CPU, upload only); (b) `--use-angle=d3d11` vs default; (c) disable MSAA (`--disable-features=...`/`--msaa-sample-count=0`); (d) `--force-gpu-mem-available-mb=<small>` | shell args only | 0 to −60 GPU [E] — unknown until measured | (a) can move cost to the renderer and slow scrolling; only kept if R+GPU drops **and** the tab/scroll timings stay within target |
| M1 | Low-memory mode after 30 s with no input, even while visible (WebView2 `MemoryUsageTargetLevel=Low`) | shell (`idle_memory.rs`) | −15 to −40 R+GPU while idle [E] | first scroll after idle re-rasterises (≈1 frame). Does not help the active-use number |
| M2 | **Boot JS diet**: 79 files / 3.3 MB load on the dashboard. Load non-dashboard code (Papers keep-alive, PdfIndexChip, git sync, restore preload) at first idle, not at boot | web | −5 to −15 renderer [E]; also speeds boot | small; prefetch on hover stays |
| M8 | **Release after a heavy screen**: on leaving reader/canvas, drop their caches (PDFium document, pdf.js worker, canvas bitmaps) and ask V8 for a GC on idle | web | dashboard-again 143 → ≈105 renderer [E] | reopening the same PDF re-parses it (≈100–300 ms) |
| M9 | Reader: do not start the pdf.js worker when PDFium renders; load text-layer extraction on demand | web | −15 on the reader [M size of the worker heap] | selection and find must still work; covered by `release-098-pdfium.spec.ts` |
| M5 | Drop the crashpad process if WebView2 allows it | shell | −2.8 [M] | lose WebView2 crash dumps. Low priority |

**Order:** M7 → M6 → M2 → M8/M9 → M1. M7 and M6 are argument changes, so they are cheap to try and to revert.

**Done when:** dashboard after 25 s shows R+GPU <200 and total <300 private, median of 5 warm launches. The per-screen table (§3b) is re-measured and recorded; reader and canvas have no target yet (say if you want one).

**Guard:** `ui-budget.mjs` gets an open-window **private** check (<300 total, <200 R+GPU), and the tile budget goes to 30, or the note next to it says why not.

---

## 4. Boot [M]

### Now (warm launch, 5 runs, ms after launch)

| Phase | Time | Owner |
|---|---|---|
| Rust shell process starts | 5 | shell |
| WebView2 browser / crashpad / network / GPU / storage / renderer processes start | 118 / 168 / 267 / 287 / 312 / 335 | WebView2 runtime |
| CDP up | 527 | WebView2 |
| App document starts | **440** (cold disk cache 655) | shell + WebView2 |
| First paint | doc + 216 | CSS/JS blocking first paint |
| Dashboard shown | doc + 396 | React tree + WASM core + vault read |
| Last JS file | doc + 646 (79 files, 3315 KB) | bundle |
| **Dashboard content ready** | **1133** (cold disk cache 1858) | — |

The earlier 908 ms "to document" figure was a cold-disk first run; warm it is 440.

### "Tens of ms like games": what it takes, honestly

- **Tab switch / note open in tens of ms (warm): yes.** That is §5.
- **Interactive cold start in tens of ms: not on WebView2.** Starting the WebView2 runtime and its 6 processes alone takes ≈335 ms before our page exists [M]. Only a native/wgpu UI with no browser could do it. That is the 0.9.9+ "canvas UI" rewrite: months of work, excluded from 0.9.8.
- Games feel instant because they draw every frame themselves and keep everything loaded. Their own cold start still takes seconds.
- **Picture first (snapshot splash): rejected by the owner.** It is dropped from the plan.

### Boot work items

| # | Item | Expected | Notes |
|---|---|---|---|
| B0 | Shell timestamps: exe main, window created, WebView2 env created, controller created, navigate | measure only | splits the 440 ms |
| B1 | Create the WebView2 environment in parallel with the shell's own setup, if B0 shows it is serial | −50 to −200 [E] | depends on B0 |
| B3 | **JS code cache.** V8 code caching does not work for `app.localhost` today (0/88 files). Fix by the WebView2 setting or serving mode that enables it | −50 to −200 parse/compile [E] | biggest unclaimed 0.9.8 speed item |
| B4 | Boot chunk diet (same work as M2) | −100 to −250 to shown [E] | also memory |
| B5 | **Remove the existing boot picture** (done in 0.9.9: the boot-snapshot component, its `lib` module, the `.boot-snapshot` CSS and its mount in `layout.tsx`). It paints the last screen as inert markup for up to 10 s; this is the "picture" the owner rejected | small boot work and storage saved [E] | tests for it are removed with it |

**Done when:** dashboard content ready <1.0 s, median of 5 warm launches. No first-pixel target.

---

## 5. Tab switch <100 ms [M]

Desktop, in the app, project ai-stuff, all nav groups unfolded. Time = click → route changed → 2 animation frames, or the screen's own content mark if it fires later. Round 1 is the first visit; rounds 2/3 reuse a kept or cached screen.

| Screen | First visit | Visit 2 | Visit 3 | Route change alone (visit 2) |
|---|---|---|---|---|
| Notes | 98 | 107 | 90 | — |
| Papers | 63 | 101 | 94 | — |
| Log | 74 | 58 | 58 | — |
| Plan | 47 | 39 | 34 | — |
| Experiments | 38 | 34 | 40 | — |
| Report | 43 | 35 | 35 | — |
| **Graph** | 180 | **370** | **384** | **≈200** |
| Home | 128 | 79 | 117 | — |

**Limit:** 2 frames after the route change shows the frame was produced, not that every row is painted. T0 adds a paint check.

**What this says:** Graph is the only large miss. Its route change itself takes ≈200 ms, so the work is in mounting the graph (layout of all nodes), not in data loading. Notes, Papers and Home sit at 80–120.

| # | Item | Expected |
|---|---|---|
| T0 | In-app timing: `performance.mark` at pointerdown and at the first frame after content paints, per tab, desktop and phone. Saved as an e2e report | measure only (the table above is the T0 baseline) |
| T1 | **Keep-alive the last 2 visited screens** (LRU, only Papers today). **Approved**, ≈6 MB each | visits 2/3 become a show/hide, ≈20–50 ms [E] |
| T2 | Graph: profile the 200 ms mount; run the layout in a worker or start from saved positions; draw first, settle after | 370 → <100 [E] |
| T3 | Notes/Papers/Home: profile the visit-2 path (list re-render); memoise rows, read from the in-memory index | 90–117 → <70 [E] |
| T4 | e2e limit `TAB_MS` 300 → 100 using the T0 timing | guard |

**Conflict:** T1 costs ≈12 MB, inside the memory budget only if M7/M6 deliver. If they do not, T1 is capped at 1 screen and that is reported.

---

## 6. Rust build speed (≈30 min [U])

**Why it is slow [M config]:**
- `jobs=1` plus a machine-wide one-rustc lock (the ≤1 GB RAM rule).
- Every worktree has its own `target` dir (3.6 GB), so a new worktree is a full cold build.
- `incremental=false` for dev/test in `~/.cargo/config.toml`.
- The shell crate `weaveforge-shell` is one large crate (≈45 modules), so any change recompiles all of it.
- It builds as both `cdylib` and `rlib`. The `cdylib` is only needed for Android, but the desktop build pays for it.
- Dev-refresh builds the shell with `--release` (incremental on).

**R0 measurements [M]** (worktree `wf-098-mem`, warm target, `cargo build -p weaveforge-shell --bin weaveforge-shell`, touch = one-line change to `apps/shell/src/menu.rs`):

| Step | Profile | Time | Peak rustc RAM |
|---|---|---|---|
| "warm" rebuild (first build after switching the incremental setting; rebuilt the shell and a share of its dependencies) | release, incremental | **432 s** | **2633 MB** |
| one-line touch | release, incremental | **13.7 s** | 626 MB |
| one-line touch, again | release, incremental | **12.3 s** | 656 MB |
| "warm" rebuild | dev (incremental off) | 87 s | 1957 MB |
| one-line touch | dev (incremental off) | **29.7 s** | 956 MB |
| one-line touch, again | dev (incremental off) | 33.0 s | 953 MB |

**What this says:**
- A **one-line change to the shell already rebuilds in 12–14 s** (release, incremental) when the target dir is warm. The ≈30 minutes you see is not the touch rebuild. It comes from **cold target dirs** (every new worktree, every incremental-setting change) rebuilding all dependencies, plus the web build and packaging in dev-refresh.
- Dev builds are slower to touch-rebuild (30–33 s) than release, because `incremental=false` in `~/.cargo/config.toml`.
- **The ≤1 GB rule is already broken by one rustc**: compiling the big shell crate peaks at 2.0–2.6 GB on its own, even with `jobs=1`. Splitting the crate (R6) is what brings the peak down; `jobs=1` cannot.

| # | Item | Expected | Needs OK? |
|---|---|---|---|
| R1 | One shared `CARGO_TARGET_DIR` for all worktrees: dependencies compile once | a new worktree builds only our crates [E]; −3.6 GB disk per extra worktree | no (safe with one cargo at a time) |
| R2 | Turn `incremental` on for dev/test (today off in `~/.cargo/config.toml`); dev-refresh keeps release+incremental | dev touch 30–33 s → ≈12–15 s, like the release row [E from M] | no |
| R5 | Desktop builds skip the `cdylib` (Android builds keep it) | one fewer link of the whole crate [E] | no |
| R6 | Split the shell crate: move stable, large modules (e.g. PDF, git, import) into their own crates so a change in one does not rebuild the others | touch rebuild of one module ≈ that crate only [E] | no; larger change, after R1/R2/R5 |
| R3 | `sccache` behind the rustc lock | helps across branches [E] | no |
| R4 | `jobs=2` | ≈1.6× [E]; peak RAM ≈2× | **yes: breaks the ≤1 GB rule** |

**Recommendation:** R1 first (it removes the cold rebuilds that cause the long waits), then R2 + R5, then re-measure a fresh-worktree build and a touch rebuild. R6 next, because it is also the only way back under the 1 GB RAM rule. R4 (`jobs=2`) is not needed: the touch rebuild is one crate, so a second job would not help it.

**Done when:** a fresh worktree builds the shell without recompiling dependencies, and a one-line shell change rebuilds in <20 s (dev and release), measured with `docs/perf/scripts/r-time.ps1`.

---

## 7. Test: the workspace still works with no database

**Setup done:** a copy of the real vault at `C:\Users\Satwik\Documents\MSc\wf-vault-dbtest-1130` (removed in the 2026-12-10 folder move; the Dev vault is now `weaveforge\dev\vault-098-real2`) (5075 files, 2.07 GB, 0 copy failures [M]). Its GitHub remote is removed (copy only). The real vault and the installed app are untouched. Dev prefs point at the copy; old prefs saved as `preferences.json.bak-dbtest-1130`.

**Baseline of the copy [M]:**

| Project | Notes | Papers | Canvas | PDF |
|---|---|---|---|---|
| ai-stuff | 17 | 144 | 0 | 28 |
| causal-forge-adam | 0 | 4 | 0 | 51 |
| hnvae | 1 | 1 | 0 | 7 |
| msc-thesis-showcase | 7 | 41 | 0 | 30 |
| thesis | 0 | 7 | 0 | 0 |
| thesis-windows | 46 | 48 | 1 | 51 |

**Steps:**
1. **DB present.** Start Dev on the copy. Record per-project counts; open a note (type, save), a paper (paint, highlight), the canvas (ink, save); search; dashboard; log/plan/experiments; error log lines. Then the full Dev e2e.
2. **Remove the DB in the copy by moving it** (not deleting): `.weaveforge/db`, `db-backups*`, `db.bad-restore*`, `db-relocated`, `tables/` and Dev's `local-pg`, `local-db-backups`, `local-pg.lock` go to `C:\Users\Satwik\Documents\MSc\wf-dbtest-moved-1130\` (removed in the 2026-12-10 move; put a new run under `weaveforge\dev\`).
3. **Restart Dev, repeat step 1.** Also: no postgres process starts; no "database" errors; the 0.9.7 `--id6` folders open.
4. **Pass:** counts identical, every action works, e2e as green as step 1, error lines not above step 1.
5. **Restore** Dev prefs from the `.bak`. The copy stays for inspection.

**Known risk:** the 0.9.7 multi-project root issue (report held item 8). If step 1 already shows "No projects yet", that is that bug, not the DB.

---

## 8. Order, guards and decisions

**Order:**
1. Rust R1+R2+R5 first (faster builds make every later step cheaper to test).
2. Memory M7 → M6 → M2 → M8/M9, each measured; B5 with M2.
3. Tabs T1 → T2 (Graph) → T3 → T4.
4. Boot B0 → B3 → B1.
5. DB test (§7) in parallel; it touches only the copy and Dev.
6. Re-measure everything with the same scripts (5 runs), full Dev e2e, then the report.

**Guards:** every change is measured before and after (median of 5 for boot/memory, 3 rounds for tabs). A change that does not move its number is reverted. Unit tests first for code changes. Full desktop + phone e2e at the end.

**Decisions:**

| # | Question | Recommendation | State |
|---|---|---|---|
| 1 | Memory metric | private bytes | recommended; please confirm |
| 2 | Keep-alive 2 screens, ≈12 MB | yes | **approved** |
| 3 | Rust: R1+R2+R5 (+R6), or also R4 `jobs=2` | R1+R2+R5, then R6; no R4 (does not help a one-crate rebuild) | **open** |
| 8 | The ≤1 GB RAM rule: one rustc already peaks at 2.0–2.6 GB on the shell crate | accept it until R6 splits the crate | open |
| 4 | Snapshot splash picture | — | **rejected**; B5 removes the existing one |
| 5 | When | before the 0.9.8 tag; the tag waits for the targets | **decided** |
| 6 | Reader/canvas memory targets | none for 0.9.8, record only | open |
| 7 | M7(a) CPU raster if it cuts GPU memory but costs scroll smoothness | keep only if tab and scroll timings stay in target | open |

---

## Appendix: how it was measured

- Memory: `scripts/perf/memory.mjs --json --dump` (per-process private + working set, Chromium memory-infra allocator dump) over CDP 9223 to WeaveForge Dev.
- Boot: 5 warm launches of Dev; process start times from WMI; document timings from the Performance API; dashboard content from the `wf:screen:dashboard:shown` mark.
- Tabs: in-app clicks on the primary nav, timed inside the page (click → `location` change → 2 `requestAnimationFrame`, or the `wf:screen:<x>:shown` mark).
- Rust: `cargo build --timings`, peak rustc working set sampled every 0.5 s.
- Scripts are in the PR under `docs/perf/scripts/`.
