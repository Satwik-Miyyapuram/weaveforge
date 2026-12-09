# wf-ink

The ink engine from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge),
as a standalone Rust crate. It turns raw pen input into smooth strokes and
stores, lays out and queries them. It does no I/O: you pass points in and get
strokes, paths and bytes back.

## What is in it

| Area | Modules |
| --- | --- |
| Capture and smoothing | `capture`, `one_euro`, `smooth`, `curve`, `width`, `contact_area`, `native_stroke` |
| Stroke outlines (perfect-freehand style) | `freedraw`, `ink_svg` |
| Storage format | `stroke_packer`, `chunk`, `chunk_read`, `decode` |
| Pages and layout | `ink_page`, `flow`, `flow_layout`, `flow_page`, `page_background`, `page_buffer`, `pdf_pages`, `zoom` |
| Editing | `hit_test`, `eraser_sweep`, `clip_to_area`, `segment`, `stroke_history`, `stroke_index`, `gesture`, `shape_snap` |
| Handwriting recognition requests | `recognise`, `vocab_match` |

Geometry is in 0.1 mm units. The maths uses fdlibm (`libm`), so outlines match
the browser's JavaScript `Math` bit for bit; golden tests in `tests/` hold that.
The JS `Math` and text rules come from
[wf-js-parity](https://github.com/Satwik-Miyyapuram/wf-js-parity), re-exported here
as `js_math` and `js_text`.

## Use

```toml
[dependencies]
wf-ink = "0.1"
```

The `specta` feature derives `specta::Type` on the IPC structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-ink` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE). The stroke outline in `src/freedraw.rs`
is ported from perfect-freehand and Excalidraw (both MIT); their notices are in
[NOTICE](NOTICE).
