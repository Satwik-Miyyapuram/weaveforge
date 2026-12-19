# UI layers and memory

Each composited layer costs GPU tiles. WebView2 runs a memory-tight app, so keep the layer count low.

## Budgets (WeaveForge Dev, 1440×900, dpr 1.5)

| What | Budget |
| --- | --- |
| Composited layers that paint, reader | ≤ 6 |
| Composited layers that paint, other screens | ≤ 8 |
| Renderer `cc/tile_memory`, reader | < 55 MB |
| Renderer `cc/tile_memory`, other screens | < 40 MB |
| GPU `gpu/shared_images` | < 50 MB |
| Dev idle working set, minimized (WebView2 + shell, no Postgres, no tracing service) | < 250 MB |

Tile and GPU memory grow with pixel count, so `budget.mjs` scales both budgets by (dpr / 1.5)²: at dpr 2 that is ×1.78 (reader tiles 97.8 MB, other tiles 71.1 MB, GPU 88.9 MB). The reader's PDF pages need their own tile budget; measured 2026-11-30 at ~50 MB dpr-normalised. Other screens measured 28–36 MB dpr-normalised, hence 40. Idle measured 202 MB minimized, 222 MB right after the probe's own memory dump.

Measured again 2026-12-02 on the 1.0.0 Dev build (fresh start, CRT theme, dpr 1.5). Dashboard: 5 layers, 48–50 MB tiles, idle 277–293 MB minimized. With `data-scanlines="off"` every budget holds: the CRT `body::after` glass breaks the overlay rule below and squashes with the title bar into a 2160×1350 layer (~12 MB). A note with ink open: 26 layers and 110 MB tiles with scanlines, 22 and 78 MB without; the CRT glass strips around the ink canvas add 3–4 layers. The rest is overlap promotion over the accelerated ink canvas plus scroller-owned layers, which the sweep leaves out. A long-running session (40 ink pages, 7 canvases mounted) idled at 453 MB, so measure idle on a fresh start.

Every Playwright attach (the desktop e2e, ink and CDP scripts) leaves an isolated world in Dev's page, and Chromium rebuilds each one on every navigation until the WebView restarts. 2026-12-14: a Dev driven by days of test runs held ~150 of them, 1.36 GB working set and ~350 MB of JS heap, against 491 MB fresh and 767 MB after two sweep runs; navigation slowed enough to fail the sweep's slow-open check. `memory.mjs`, `budget.mjs` and the e2e fixture print a `restart WeaveForge Dev` warning past 20 worlds (`scripts/lib/stale-worlds.mjs`).

Per-screen sweep 2026-12-03 (1.0.0 Dev, CRT on, dpr 1.5). approxMB is width × height × 4 per layer, so it overstates tall scrollers, where Chrome rasterises only visible tiles. Every screen carries the same base set: root scroller, `nav.nav` and its scroller, the title bar, and the CRT glass strips. The CRT overlay stays by choice, so the strips stay too.

| Screen | Layers | approxMB | Beyond the base set |
| --- | --- | --- | --- |
| Dashboard, lists, experiments, git, plan, log, report, Overleaf, AI review, shared, settings | 8 | 18–19 | nothing |
| Papers | 9 | 41 | page scroller + overlay scrollbar track |
| Notes | 9 | 26 | same as papers |
| Graph | 10 | 25 | graph canvas + stage bar over it |
| Workspace, markdown note (edit or read) | 12 | 30 | explorer scroller, sticky section heads, tab strip, crumbs |
| Workspace, PDF | 23 | 76 | page canvases (visible ones), one pen canvas per visible page, text layer; no duplicates |
| Workspace, ink note (1 page) | 18 | 56 | live ink canvas; the static page canvas under it is hidden (`covered`), which saved 2 layers / ~33 MB on the note measured before the fix (26 / 104) |

Measured again 2026-12-17 (Dev, CRT on, dpr 1.5, fresh load), counting every drawing layer. Every screen pays ~25 MB of fixed layers: `#document` 11.1, title bar 11.1 (the CRT glass squashes into it), `nav` and its links. Reader: 18 → 6 layers, tiles 91 → 70 MB, settled private bytes 625–649 → 610 MB. A 2D canvas is always composited, and everything painted over it (text layer, pen canvas, overlays) then gets its own layer by overlap; pages now paint offscreen and show as an `<img>` (`page-bitmap.ts`), which paints into the scroller's tiles. Ink note: 17 → 11 layers (~50 MB): static pages draw as SVG, so only the live ink canvas is composited. With the window on screen the GPU process holds 210–300 MB private bytes on every screen on an integrated GPU, so the dashboard alone sits near 457 MB private bytes; that floor is the driver's, not ours. Minimized idle working set is a different number (WebView2 trims it) and stays under 300 MB. The reader's analysis worker (heap 2–13 MB) now ends 30 s after its last request.

Tried and dropped: drawing the page breaks into the live ink layer cut layers to 17 but raised approxMB to 89. Sticky explorer heads and the CRT strips would need a look or behaviour change to remove.

Check with Dev running: `node scripts/perf/budget.mjs` (add `--idle` with Dev minimized for 90 s: minimizing sets WebView2's memory target Low, which trims working set, not private bytes). It exits 1 and prints one `OVER` line per broken budget. The numbers live in `scripts/lib/ui-budget.mjs`. The desktop sweep's tab test checks the layer budget on every rail tab (`.agents/testing.md`). Layers that draw nothing (`drawsContent: false`) cost no tiles and are not counted. The sweep also leaves out layers a scroller owns (a list's scroll contents, sticky heads inside it), since they grow with the data; `budget.mjs` counts every drawing layer. On the reader that includes the PDF page canvases inside the scroller, so `budget.mjs` reports ~11 there; the sweep's count (scroller layers left out) is the layer gate.

## Input budget (per keystroke, per pen move)

| What | Keystroke | Pen move |
| --- | --- | --- |
| DOM mutations outside the edited element | ≤ 0.25 | ≤ 0.25 |
| Layouts | ≤ 3 | ≤ 1 |
| Style recalcs | ≤ 7 | ≤ 2 |
| Script | ≤ 8 ms | ≤ 4 ms |

Check with Dev running and a note open: `node scripts/perf/input-budget.mjs key` (types and deletes 20 characters) or `pen` (one 40-move stroke, pen tool on). It prints the first outside mutation targets and any `<html>` attribute that changed. Measured 2026-11-30: keystroke 0.15 outside (the note aside's word count and the scrollbar thumb, both content-driven), 2.3 layouts, 5.9 style recalcs, 3.1 ms. Pen move 2.3 outside before the fix: React 19 re-sets a hidden `<input>`'s `type` and `name` on every update, so the ink host's file pickers mutated the DOM each move until they were memoised. Keep inputs out of components that re-render per pen move. The toolbar's roving tab stops wrote every `tabIndex` each render and the page field re-rendered per move; both fixed, and pen move measured 0.1 outside: one-off changes per stroke (Undo enabling, the aside, the scrollbar thumb). A write on every move is ≥ 1 per event, so ≤ 0.25 still catches it.

## Rules

- No fixed full-window overlays (`position: fixed; inset: 0` with paint, `body::after` effects). Paint effects such as the CRT scanlines as `background-image` on `body`.
- No `mix-blend-mode` or `filter` on anything over a scroller. Each forces its own layer and repaints on scroll.
- Put `contain: paint` on panes that scroll their own content (the reader has it on `.pdf-reader-scroll`). Check that popovers and menus inside still show, since it clips overflow.
- Don't add `isolation: isolate` or `will-change` to make something "faster". Measured, they raised tile memory.
- Canvases off screen get 0×0 so they hold no backing store.
- Menus, dialogs and palettes mount only while open.
- Long lists use `content-visibility: auto` with `contain-intrinsic-size`.

## Finding why something is a layer

Over CDP, `LayerTree.enable` then `LayerTree.compositingReasons` for each layer gives the reason (Overlap, ScrollDependentPosition, ...). An "Overlap" layer means something composited sits under it; fix the one underneath.
