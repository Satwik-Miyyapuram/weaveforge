# Ink core

The ink core does the geometry of handwriting. It smooths a pen stroke, turns it into curves, sets the nib width, packs points for storage, and decides what a lasso or an eraser touches.

## Strokes on disk

An ink note pairs with its strokes by file name, never by note id. `notes/foo.ink.md` holds the text layer and, in its front matter, `ink-page-order`. Its pages are in the folder beside it, one file per page: `notes/foo.ink/<ulid>.inkb`.

- `FolderInkNotes` (`apps/web/src/features/ink/infrastructure/parts.ts`) finds a note's file by scanning the folder for `*.ink.md` and reading each `weaveforge-id`. The id finds the file; the file's name finds the strokes. When two files carry one id (a copied note), neither gets strokes and the scan logs an error naming both, so a write never lands in the wrong note's folder.
- A folder `foo.ink/` holds strokes only when `foo.ink.md` sits beside it. Any other folder whose name ends in `.ink` is an ordinary folder: the scan looks inside it for notes, and reports it only if it holds page files.
- Renaming or moving a note in the app moves its strokes folder too (called by the mirror before it removes the old file). Each page is written to `<name>.part`, read back, renamed into place and read back again. Until every page is copied, a failure removes only what this run wrote and the old note file stays, so the next sync tries again. After that the copy is never removed: an old page that cannot be deleted is left and reported. A run cut off half way resumes. A folder at the new name that holds anything other than same-bytes copies of the old pages is never overwritten. A rename that changes only letter case goes through a temporary `<name>.ink.moving` folder.
- Deleting a note leaves its strokes folder. A scan reports a `foo.ink/` with no `foo.ink.md` and leaves it.
- Migration: strokes used to live in `.ink/<weaveforge-id>/`. A scan copies each page the sibling folder lacks through a `.part` file, checks it by SHA-256, and leaves `.ink/` as it was. A page already in the sibling folder is never overwritten, so a copy cut off half way is finished next time. When every page is across, the scan writes `.weaveforge/ink-migrated/<id>` and never copies that `.ink/<id>/` again, even if the sibling folder is later deleted. A `.ink/<id>/` with no note is reported, never deleted.

## What lives in Rust

The engine is its own crate, `wf-ink`: smoothing, curves, nib widths, zoom, the live stroke packer, the stored chunk format and page layout, a port of `packages/core/src/ink` with no I/O. `wf_core::ink` re-exports it and adds the parts that need the rest of `wf-core`: note files, paths, figures, palette and print.

Each file below owns one part:

- `chunk`: the ink chunk container, one page in columnar binary.
- `chunk_read`: reads a checked chunk body back as the page model, and the stroke and absolute point walks that `ink-chunk-read.ts` views call. `ink-chunk-read.ts` still decodes line text in TS.
- `clip_to_area`: the box a stroke may be drawn in, and where the pen leaves it.
- `clipboard`: clipboard text for copied figures and lassoed strokes.
- `contact_area`: a touch's contact area in mm², from its CSS-pixel box, for the palm rule.
- `curve`: the cubic Hermite span drawn between each pair of points.
- `decode`: picks among an engine's readings of each word and says how sure it is. `capped_engine_confidence` (`inkCappedEngineConfidence` is wasm `cappedEngineConfidence`) caps an engine's line confidence below certainty.
- `eraser_sweep`: the state of one erase sweep (who sweeps, whether the back tip made it, the sticky hover). It returns the cursor action (`none`, `show`, `keep`, `restore`); the DOM target and its saved cursor stay in TypeScript (`application/eraser-tip.ts`), so this is a THIN port.
- `figure`: figures placed on a page, written as image refs in the page text.
- `hit_test`: point and segment tests for lasso selection and erasing. `polygon_bounds` (wasm `inkPolygonBounds`) gives the box round a lasso loop.
- `ink_constants`: the tuning numbers of width, zoom, smooth, segment, decode and figure. The core TS modules still hold these as their own constants; there is no wasm export.
- `ink_engine`: facts about the ink engines this build knows.
- `ink_page`: the page model and text-layer helpers.
- `ink_paths`: stroke paths and chunk ids for ink notes. `ink_strokes_dir` (wasm `inkStrokesDir`) gives the strokes folder of a note file, `notes/foo.ink.md` -> `notes/foo.ink`, and `ink_chunk_path` (wasm `inkChunkPath`) one page in it, `notes/foo.ink/<ulid>.inkb`. `legacy_ink_dir` (wasm `legacyInkDir`) gives the old `.ink/<weaveforge-id>` folder, read only by the one-time migration. `chunk_id_of_file_name` (wasm `inkChunkIdOfFileName`, called through `readyCore()`) gives the id a file name carries, only for a valid `<ulid>.inkb`. `ink_chunk_blob_key` (wasm `inkChunkBlobKey`) builds the blob key `<user>/<note>/ink/<ulid>.inkb`, `ink_chunk_blob_spec` (wasm `inkChunkBlobSpec`) gives the `vault-assets` bucket and octet-stream type, and `ink_chunk_ids_in_listing` (wasm `inkChunkIdsInListing`) keeps and sorts the chunk ids in a folder listing. The blob and folder stores in `apps/web/src/features/ink/infrastructure/parts.ts` do only the fetch, upload, stat and list calls.
- `ink_print`: a page as a printable HTML document.
- `ink_svg`: a page as an SVG document.
- `js_math`: JavaScript `Math` semantics where Rust differs, so geometry matches.
- `one_euro`: the 1-Euro pen filter, a port of the TypeScript wrapper.
- `page_background`: where a page background sits on the A4 sheet. `is_pdf` and `is_page_source` (wasm `inkIsPdf`, `inkIsPageSource`) say whether a file is a PDF, or any page source (a PDF or an image), by MIME or a `.pdf` name in any case.
- `page_scissor`: the WebGL page scissor box, `[x, y, w, h]` in device pixels with GL's bottom-up rows (wasm `inkPageScissor`). The WebGL renderer was removed in 0.9.5, so the app no longer calls this export.
- `page_history`: one undo order for a page's strokes and figures.
- `page_math`: the fit, the selection's text and the figure hit test.
- `page_text`: the page text once handwriting is recognised.
- `palette`: the colour maths of the ink palette: a palette entry as CSS or hex, the name a hex came from, the parse of a computed colour, and whether two palettes match.
- `pdf_pages`: which pages of a PDF the user meant, such as `all` or a list.
- `pen_pointer`: the pen's eraser end and barrel button, read from a pointer event.
- `decode`: scores a recognised line from its words' readings, and `helper_line` (wasm `inkLineFromHelper`) scores one Windows Ink helper line. A line with no words keeps its text and its confidence is capped under certainty.
- `native_stroke`: `flat_stroke_samples` (wasm `inkFlatStrokeSamples`) turns a native shell's flat stroke into CSS-pixel samples, clamping pressure and dropping a partial tail. One call per stroke at pen-lift.
- `recognise`: confidence mapping and the other pure parts of recognition. `band_union` (wasm `inkBandUnion`) spans the y-bands of a line's strokes, or is none when there are none.
- `recognition_request`: builds the request the page sends to the desktop recogniser (`buildInkRequest`, flattening strokes to x, y, pressure) and checks the request the desktop reads (`read_ink_request`).
- `render_instances`: the backing-store ratio for a page canvas (`backing_ratio`, used by `render/parts-1.ts`) and the highlighter-pass test (used by `trail`). The WebGL instance packer that lived here went with the WebGL renderer.
- `render_strokes`: the strokes in the shape the one renderer takes, with colour names resolved.
- `segment`: groups a page's strokes into the lines a recogniser reads.
- `shape_snap`: fits a line, rect, ellipse or arrow to a freehand mark.
- `smooth`: resampling and a binomial filter for stroke smoothing.
- `stroke_index`: the page's stroke index, a packed Hilbert R-tree over the live strokes' bounds (a port of `flatbush` 4.6.2, checked against it by `tests/stroke_index_golden.rs`). wasm `InkStrokeIndex` builds it (`rebuild(ids, boxes)`) and answers `nearBox`, `nearPoint`, `nearSegment` and `containing`, skipping strokes the page buffer's `aliveFlags()` marks erased. The worker builds it lazily through `readyIndex` in `worker/ink-page-logic.ts`; no code imports `flatbush` now (the package entry in `apps/web/package.json` still needs removing).
- `gesture`: the pointer route picker (a question-driven state machine: sweep tip, admit, hit-selection, sweep tool, intercept, then the route) and `StrokeEdgeSplit` (cuts a stroke where it leaves the paper). The DOM, pointer events and the eraser cursor stay in TypeScript (`application/ink-gesture.ts`), so this is a THIN port.
- `stroke_packer`: packs a stroke for storage while it is written.
- `trail`: the diameter of the delegated ink trail, and `trail_alpha` (wasm `inkTrailAlpha`): a highlighter's trail is translucent (0.35), a pen's is opaque.
- `vocab_match`: near-miss vocabulary matching for recognised text.
- `width`: nib widths from pressure, speed and the clamp.
- `zoom`: the ink zoom table.

## How the app calls it

The app reaches the core through `readyCore()` from `@/lib/rust-core`. The wasm exports live in `crates/wf-wasm/src/` and are wrapped in `packages/wf-wasm/src/`.

Examples of exports:

- Geometry: `inkCurveAt`, `resampleInkStroke`, `smoothInkStroke`, `nibWidth`, `clampInkZoom`, `inkZoomIn`, `inkZoomOut`.
- Stroke packing: `packInkStroke`, `createInkStrokePacker`.
- Render: `toRenderStrokes`, from `ink_render_strokes.rs`.
- Filter: `oneEuroAlpha`, `inkPositionOptions`, `inkPressureOptions`, from `one_euro.rs`. The tuned options are read at call time, not copied into TypeScript.
- Pen: `isPenEraserPointer`, `isPenBarrelPointer`.
- Hit tests: `inkPointInPolygon`, `pointInArea`, `clipSegmentToArea`.
- Clipboard: `figureClipText`, `parseFigureClip`, `pastedFigurePlace`, `strokeClipText`, `parseStrokeClip`, `pastedStrokesPlace`.
- Print and SVG: `inkPrintDocument`, `inkPageSvg`.
- Palette: `paletteCss`, `paletteHex`, `paletteName`, `parseCssColour`, `samePalette`, from `ink_palette.rs`. Their TS types are declared in Rust.
- Native argb: `inkArgbHex(colour, alpha)`, from `ink_palette.rs`. It reads the Rust light theme (`LIGHT_THEME` in `palette.rs`) and answers `#aarrggbb` for the native shell's pen. A test in `native-bridge.test.ts` pins that table against `INK_RENDER_COLOURS`.
- Palm rule: `contactAreaMm2`, from `ink_palette.rs`. Its wrapper takes a `{ width, height }` pointer event.
- Canvas ratio: `inkBackingRatio`, `usesInkHighlighterPass`, from `ink_render_instances.rs`. Their TS types are declared in Rust. `backingRatio` in `render/parts-1.ts` calls the first through `readyCore()`, so the core must be loaded before the layout hook runs. Tests preload it with `before(loadTestCore)`.

The palette functions take the palette as an object of colour name to `[r, g, b]`. The wrapper turns it into ordered pairs for the wasm side, so a name that appears twice resolves as the JavaScript object does. `ink-palette.ts` and `pen-gate.ts` call these through `readyCore()`, so they need the core loaded first.

Two real call sites:

- `apps/web/src/features/ink/ui/use-ink-selection.ts` calls `readyCore().pastedStrokesPlace(...)`.
- `apps/web/src/features/ink/ui/use-ink-page-media.ts` calls `readyCore().pastedFigurePlace(...)`.

The pen filter is loaded lazily. `apps/web/src/features/ink/application/parts-2.ts` reads `readyCore().NibFilter` and `readyCore().OneEuroFilter` on first use.

## What stays in TypeScript, and why

The pen capture, haptics and React state stay in TypeScript. They depend on browser pointer events and component lifecycles, which Rust cannot see.

The filter wrapper stays too. `apps/web/src/features/ink/application/parts-2.ts` exports `inkPositionOptions()`, `inkPressureOptions()`, `OneEuroFilter` and `NibFilter`. `NibFilter` is a TypeScript class over the wasm handle, so callers keep the same shape. Pen capture, `pen-capture-session.ts`, `pen-haptics.ts` and `pdf-ink-sampler.ts` import it from there.

The Rust `one_euro` module ports the maths only. The wrapper owns the lazy load and the two shared instances.

The palette keeps its data and its DOM read in TypeScript. `apps/web/src/features/ink/render/parts-1.ts` keeps `INK_RENDER_COLOURS`, `INK_COLOUR_TOKENS`, the `InkPalette` types and `readThemePalette`, which reads the live theme off a probe element. The colour maths moved to Rust. The `InkPenGate` state machine and its constants (`PALM_CONTACT_AREA_MM2`, the timing windows) stay in `pen-gate.ts`, which only delegates `contactAreaMm2`.

The app's ink worker, renderers and storage are in TypeScript too. These files touch a browser or device API, or keep state that lives in JavaScript:

- `application/pen-haptics.ts`: calls the device vibration API.
- `application/pen-capture-session.ts`: holds the pointer-event session state.
- `application/ink-chunk-codec.ts`: uses `CompressionStream` and `DecompressionStream`.
- `application/ink-pending-writes.ts`: tracks in-flight save promises by note.
- `application/load-in-order.ts`: runs async JavaScript loaders and collects their results.
- `render/canvas-renderer.ts`: the only ink renderer. It fills freehand outlines on a Canvas 2D context.
- `infrastructure/routed-ink-chunk-store.ts`: reads and writes chunks through storage I/O.
- `worker/ink-background.ts`, `worker/ink-export.ts`, `worker/ink-paste.ts`: handle worker messages over fetch and storage.
- `worker/ink-worker.ts`: the worker's message pump. It feeds the renderer, schedules frames, and copies a committed stroke into transferable arrays for `postMessage`.
- `worker/ink-page-logic.ts`: keeps the page state (buffer, index, selection, undo history) that the worker's messages change. The maths it runs is in Rust: picking goes through `InkStrokeIndex`, a move through `inkTranslateStroke`.

## More ink modules

| Module | Rust fn | wasm export | TS caller |
| --- | --- | --- | --- |
| `capture` | `CaptureStream` (`new`, `reset_filter`, `forget_last`, `consume`), `resolve_time` | `InkCaptureStream` (`resetFilter`, `forgetLast`, `consume`); `resolve_time` native only | `apps/web/src/features/ink/application/parts-2.ts` |
| `chunk_flow` | `encode_ink_flow_chunk_body`, `check_ink_flow_chunk_body`, `ink_flow_chunk_header_bytes`, `read_ink_flow_chunk_header` | `encodeInkFlowChunkBody`, `checkInkFlowChunkBody`; header fns native only | `packages/core/src/ink/flow.ts` (flowing notes, flag `ink.flowingPages`) |
| `constants` | `ink_constants` | — | — |
| `flow` | `anchor_at`, `place`, `fingerprint`, `match_blocks`, `reanchor`, `paginate` | `inkAnchorAt`, `inkPlaceAnchor`, `inkBlockFingerprint`, `inkMatchBlocks`, `inkReanchor`, `inkPaginate` | `packages/core/src/ink/flow.ts` (flowing notes, flag `ink.flowingPages`) |
| `flow_blocks` | `markdown_blocks` | `inkMarkdownBlocks` | `packages/core/src/ink/flow.ts` (flowing notes, flag `ink.flowingPages`) |
| `flow_layout` | `column_blocks`, `ink_bottoms`, `merge_sheets`, `split_column` | `inkColumnBlocks`, `inkBlockInkBottoms`, `inkMergeSheets`, `inkSplitColumn` | `packages/core/src/ink/flow.ts` (flowing notes, flag `ink.flowingPages`) |
| `flow_page` | `anchor_page`, `place_page`, `reanchor_section` | `inkAnchorPage`, `inkPlacePage`, `inkReanchorSection` | `packages/core/src/ink/flow.ts` (flowing notes, flag `ink.flowingPages`) |
| `freedraw` | `freedraw_path`, `ink_freedraw_path`, `get_free_draw_svg_path`, `is_simulated_pressure`, `densify_hermite`, `smooth_keeping_corners`, `turn_degrees` | `freedrawPath`, `inkFreedrawPath`, `isSimulatedPressure` | `render/canvas-renderer.ts`, `render/freehand-stroke.ts`, `canvas/ui/canvas-ink.tsx`, `worker/ink-worker.ts` |
| `page_buffer` | `bounds_of`, `bounds_intersect`, `bounds_union`, `bounds_contain`, `page_bounds`, `kept_indices`, `clamp_background_index`, `stroke_pressures`, `translate` | `inkBoundsOf`, `inkBoundsIntersect`, `inkBoundsUnion`, `inkBoundsContain`, `inkPageBounds`, `inkKeptIndices`, `inkClampBackgroundIndex`, `inkStrokePressures`, `inkTranslateStroke` | `apps/web/src/features/ink/application/parts-3.ts`, `worker/ink-page-logic.ts` |
| `stroke_history` | `stroke_history_step` | `inkStrokeHistoryStep` | `apps/web/src/features/ink/worker/ink-page-logic.ts` |
| `worker_route` | `ink_worker_route`, `pen_pressure_byte` | `inkWorkerRoute`, `inkPenPressureByte` | `apps/web/src/features/ink/worker/ink-worker.ts` |

Rules:

- `capture`: a sample with a non-finite `x` or `y` is dropped. A real sample repeating the last one's time and point is dropped. A predicted run is filtered from a saved filter state, which is restored after it, so predictions never move the stroke that follows. `resolve_time` uses `t`, else `timeStamp`, else `now`, whichever is finite first.
- `chunk_flow`: a version 2 chunk is a version 1 body, padded to 4 bytes, then `block_count`, one `u32` block per stroke (`u32::MAX` for the note's start) and one fingerprint per block. Version 1 readers refuse it by version; the version 2 reader refuses a version 1 chunk, which stays a paged note. Paged notes keep writing version 1.
- `constants`: one object holds the tuning numbers of width, zoom, smooth, segment, decode and figure. The TS core keeps its own copies. `packages/core/src/shared/rust.ts` documents the return type; no TS call site was found.
- `flow`: a stroke anchors to the last block whose top is at or above its first point, as `dx, dy` from that block's top-left; above the first block it anchors to the note's start. `match_blocks` pairs old and new blocks by text fingerprint (closest index wins), then lets an unmatched old block take the first free new block between its matched neighbours (an edited block). `reanchor` moves ink of a deleted block to the previous surviving block at its old position, or to the start; ink is never dropped. `paginate` is greedy: a new sheet starts before a block whose text or ink would cross the sheet; a block taller than a sheet splits between lines; a drawing taller than a sheet is clipped.
- `flow_blocks`: blank lines separate blocks; a heading and each list item start their own block; a run of `>` lines is one quote; a fenced code block keeps its blank lines and runs to the end of the text when unclosed.
- `flow_layout`: sheets stack edge to edge on one column, sheet `k` from `k x sheet_height`. A block that starts a sheet sits at the top margin; a block split between lines keeps its top on its first sheet. `split_column` puts a stroke on the sheet under its first point and drops a recognised line whose strokes land on different sheets.
- `freedraw`: the stroke outline as an SVG path, ported from the former TS modules (`excalidraw-freedraw.ts`, `corner-smoothing.ts`, `hermite-densify.ts`) and byte-identical to them; `crates/wf-ink/tests/freedraw_golden.rs` checks against outputs recorded from the TS. Maths goes through `libm` so it matches V8 bit for bit. A turn sharper than `CORNER_DEGREES` (50) is pinned; smoothing never moves the ends. `FreedrawShape.detail` is the zoom detail: every cleanup span is divided by it, so a stroke written zoomed in keeps the same screen-pixel point spacing; detail 1 is unchanged. Pressure counts as simulated when every sample is within 1/255 of 0.5. The shape knobs and `DEFAULT_FREEDRAW_SHAPE` the settings panel edits stay in `render/freedraw-shape.ts`.
- `page_buffer`: `bounds_intersect` and `bounds_contain` grow the boxes by `slack`. `page_bounds` skips dead or empty strokes and returns `EMPTY_BOUNDS` when none are left. `clamp_background_index` gives 0 for a non-finite index, else rounds and clamps to 0 to 255. `stroke_pressures` stores 0 for a missing or `NaN` entry. `translate` adds the move in f64, stores f32 as a `Float32Array` write does, and returns the new box.
- `stroke_history`: a `record` clears the redo stack. `undo` and `redo` return an action for the page, or none when there is nothing to take.
- `worker_route`: `samples` and `stroke-end` run only for the live stroke with the same id. `replace-page` and `ink-shown` run only for the page on show. Pass-through types run unguarded; anything else, including `samples-returned`, is ignored. `pen_pressure_byte` is `round(p * 255)` clamped to 0 to 255, with `NaN` kept.

Source: `crates/wf-ink/src/` (engine) and `crates/wf-core/src/ink/` (workspace glue)
