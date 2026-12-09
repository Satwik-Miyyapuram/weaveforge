# wf-canvas

[JSON Canvas 1.0](https://jsoncanvas.org) (Obsidian's `.canvas` files), from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).
Reading is lenient and lossless: a missing required field reads as its empty value
(and `validate` reports it), and an unknown node type or field is kept and written
back. Writing follows Obsidian's layout, one node or edge per line, so a moved node
is a one-line diff.

| Module | What |
| --- | --- |
| crate root | `parse_canvas`, `canvas_text`, `normalize_canvas_text`, `validate` (`CanvasIssue`), node and group geometry (`node_rect`, `canvas_bounds`, `group_members`) |
| ink | Freehand strokes kept in the canvas under `wfInk`: `read_ink`, `write_ink`, `stroke_rect`, `strokes_hit` |
| merge | `merge_canvas_with_ink`: three-way merge of two canvases edited from one base: nodes and edges line by line, strokes by id |
| `excalidraw` | Excalidraw import and export: strokes and shapes become ink strokes, text and images become nodes |

## Use

```toml
[dependencies]
wf-canvas = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-canvas` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
