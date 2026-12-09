# wf-markdown-format

Google Docs-style formatting for a markdown editor, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).

Each format (bold, italic, code, headings, lists, …) takes the document, the
selections and the main head, and returns the edits plus the selection after
them (`Outcome`), for the caller to apply in one transaction. Offsets are UTF-16
code units, as CodeMirror counts.

- `apply(format, doc, ranges, main_head)` runs one format.
- `format_for(id)` and `action_infos()` list the formats for menus and shortcuts.

## Use

```toml
[dependencies]
wf-markdown-format = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-markdown-format` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
