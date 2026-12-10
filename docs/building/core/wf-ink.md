# Ink engine (`wf-ink`)

`crates/wf-ink` is the ink engine on its own: smoothing, curves, nib widths, zoom, the live stroke packer, the stored chunk format, page layout and recognition requests. It is a port of `packages/core/src/ink` with no I/O, and it depends only on `serde`, `serde_json` and `unicode-properties` (plus `specta` behind the `specta` feature, for `wf-bindings`).

`wf-core` re-exports it as `wf_core::ink`, so callers keep the `wf_core::ink::*` paths. The parts that need the rest of `wf-core` (note files, paths, figures, palette, print) stay in `crates/wf-core/src/ink/`. `wf_core::sync::ink_note` re-exports `wf_ink::paper` (the paper, page cap and chunk id shape), and `wf_core::search::js_text` re-exports `wf_ink::js_text`.

What each module does is in [ink](ink.md).

Tests: `cargo test -p wf-ink`. The crate keeps its own unit tests; the tests that need note frontmatter live in `wf_core::sync::ink_note`.
