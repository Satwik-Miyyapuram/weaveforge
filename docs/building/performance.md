# Performance

How the desktop app stays quick to switch and light on memory, and how to
measure it. Every number below is read from the code or a script, not promised.

## Keep-alive screens

`KeepAliveProvider` and `KeepAliveRoute` (`apps/web/src/app/keep-alive.tsx`)
keep a heavy screen mounted when you leave it, so coming back costs no
unmount and mount (the comment in the file cites about 110 ms for Papers).

- A route page wraps its screen in `<KeepAliveRoute path="/papers" scope="Papers">`
  (`apps/web/src/app/papers/page.tsx`).
  Today only Papers does. The provider sits in `app-shell.tsx`.
- Each path has one entry. `scope` names the error boundary, `KeptBoundary`,
  which stands in for the route's `error.tsx`.
- A screen that is not shown gets `display: none`, `inert`, and
  `ScreenActiveContext` false. `data-shown` marks the shown one.
  `useScreenActive` reads the context, so a screen can pause work while hidden.
  `useWhileShown(value)` holds the value as of the last render while shown.
- A project switch drops every kept screen. The phone layout turns keep-alive
  off (`enabled` is false when the breakpoint is mobile), so a screen renders in
  place there.

## Screen shown

- `lib/screen-shown.ts` marks `wf:screen:<name>:shown` with a measure from the
  last navigation start (`wf:nav:start`), through `useScreenShown`.

## Memory

- `useReleasedWhileHidden` (`lib/hooks/use-released-while-hidden.ts`) is true
  once a screen has been hidden for `HIDDEN_RELEASE_MS` (60 seconds). Heavy
  parts that can be rebuilt, such as painted pages and caches, free themselves
  then and repaint on return. It is false again as soon as the screen is shown.
- While the window is minimized — or after 5 minutes unfocused or 30 seconds
  without input while focused — the shell asks WebView2 for a Low memory target
  and goes back to Normal on activity/restore (`apps/shell/src/idle_memory.rs`,
  Windows, WebView2 runtime 1.0.1774 or newer). The page keeps running, so sync
  and timers go on. Other platforms do nothing.
- PDF rendering outside Overleaf uses PDFium (`@embedpdf/pdfium`), loaded lazily
  when a PDF page is drawn; `pdfjs-dist` is used only by the Overleaf IDE preview.

## Measuring

- `node scripts/perf/memory.mjs [--json] [--dump]` reads WeaveForge Dev over
  CDP (port 9223, or `CDP_PORT`) and prints the JS heap, wasm memory, DOM,
  canvases, images, workers and the working set of every WebView2 process by
  type, plus the shell. `--dump` adds Chromium's own split and takes about 5
  seconds. It is read-only.
- `node scripts/perf/budget.mjs [--idle]` checks the composited layer, tile, GPU,
  and private-memory budgets from `.agents/ui-layers.md` against WeaveForge Dev.
- `node scripts/perf/input-budget.mjs key|pen` measures DOM mutations, layouts,
  style recalcs, and script time per keystroke or pen move in WeaveForge Dev.
- `node scripts/perf/baseline.mjs [out-dir]` records a multi-phase navigation,
  PDF scroll, and ink-scroll timing/memory baseline against WeaveForge Dev.
- `npm run bundle:budget` (`scripts/check-bundle-budget.mjs`) sums the gzipped
  JS each route loads from the build manifest and compares the largest against
  a budget. It is a ratchet: the default (`ROUTE_BUDGET_KB`) is 445 KB (457 KB
  with the 12 KB environment allowance), and a few routes have a higher
  allowance that may only come down. Run it after `npm run build`.
- `npm run wasm:budget` (`scripts/check-wasm-budget.mjs`) checks the gzipped
  size of `packages/wf-wasm/pkg/wf_wasm_bg.wasm` and its JS glue against the
  ratcheted WASM budget.

## Related

- [Developer guide](dev.md)
- [How WeaveForge is put together](architecture-map.md)
