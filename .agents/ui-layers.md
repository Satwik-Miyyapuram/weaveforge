# UI layers and memory

Each composited layer costs GPU tiles. Keep layer counts and per-input DOM work within the budgets enforced by `scripts/lib/ui-budget.mjs` and `scripts/lib/input-budget.mjs`.

## Budgets (WeaveForge Dev, 1440×900, dpr 1.5)

| What | Budget |
| --- | --- |
| Composited layers that paint, reader | ≤ 6 |
| Composited layers that paint, other screens | ≤ 8 |
| Renderer `cc/tile_memory`, reader | < 55 MB |
| Renderer `cc/tile_memory`, other screens | < 40 MB |
| GPU `gpu/shared_images` | < 50 MB |
| Dev total private bytes, idle (minimized 90 s) | < 300 MB |
| Dev total private bytes, any screen (peak) | < 500 MB |

Tile and GPU budgets scale by `(dpr / 1.5)²` (`scripts/lib/ui-budget.mjs`).
Private bytes total every WebView2 process plus the shell (not Postgres or the CDP tracing service); minimizing trims working set, not private bytes. 2026-12-16: 296 MB fresh dashboard; reader 497–592 MB and graph 541–567 MB, both still over the peak budget. 2026-12-20: idle 285 MB; reader 407 MB open but 635 MB peak after scrolling every page (GPU raster cache); graph 461 MB, its shadow canvas 0×0 once you leave. Reader 6 and graph 8 layers when the nav list fits; an overflowing nav list adds its own scroller layer (+1).

## Input budget (per keystroke, per pen move)

| What | Keystroke | Pen move |
| --- | --- | --- |
| DOM mutations outside edited element | ≤ 0.25 | ≤ 0.25 |
| Layouts | ≤ 3 | ≤ 1 |
| Style recalcs | ≤ 7 | ≤ 2 |
| Script | ≤ 8 ms | ≤ 4 ms |

## Checking & measurement gotchas

- `node scripts/perf/budget.mjs [--idle]` — checks layer/memory budgets against running Dev (`--idle` requires Dev minimized for 90 s; minimizing trims working set, not private bytes).
- `node scripts/perf/input-budget.mjs key` or `pen` — checks input budgets with a note open in Dev. Run `key` with the note's Preview toggle off: Split preview re-renders the note on every keystroke by design (1 outside mutation per key).
- `node scripts/perf/memory.mjs` — breaks down JS heap, wasm, DOM, canvases, workers, and process working sets.
- The desktop sweep tab test checks layer counts per rail tab (`.agents/testing.md`).
- **Measure idle on a fresh start:** long-running sessions and cached ink canvases inflate working set.
- **Restart Dev past 20 stale worlds:** each Playwright attach leaks an isolated world until restart (`scripts/lib/stale-worlds.mjs` warns automatically).
- **Scroller layers:** the sweep excludes scroller-owned layers (the layer gate); `budget.mjs` counts all painting layers (`drawsContent: true`), so reader PDF pages inside the scroller report higher there.
- **GPU private bytes ≠ working set:** on integrated GPUs the driver holds a baseline private-bytes floor even on simple screens; idle budget measures minimized working set.

## Rules

- No fixed full-window overlays (`position: fixed; inset: 0` with paint, or `body::after` effects). Paint effects like CRT scanlines as `background-image` on `body`.
  - **Approved exception (CRT theme):** `.crt-glass` and `.crt-glass-strip` (`apps/web/src/app/styles/brutal.css`, z-index `10099`, `pointer-events: none`) draw scanlines/vignette into small canvases (or strips around ink canvases) instead of a full-window CSS gradient so GPU memory stays bounded and scanlines appear over menus/ink. Under all non-CRT themes or with scanlines off, `.crt-glass` stays unmounted/0×0 (`sweep-checks.ts` verifies `.crt-glass`).
- No `mix-blend-mode` or `filter` on anything over a scroller.
- Put `contain: paint` on self-scrolling panes (verify popovers/menus inside are not clipped).
- Do not add `isolation: isolate` or `will-change` speculatively; they raise tile memory.
- Size off-screen canvases to `0×0` so they hold no backing store.
- Mount menus, dialogs, and palettes only while open.
- Use `content-visibility: auto` with `contain-intrinsic-size` on long lists.
- Keep hidden `<input>` elements memoised outside components that re-render per pen move (React 19 re-sets `type`/`name` on update).

## Debugging unexpected layers

Over CDP, call `LayerTree.enable` then `LayerTree.compositingReasons` per layer. An `Overlap` reason means a composited element sits underneath; fix the layer beneath it.
