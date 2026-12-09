# wf-paste

Clipboard paste cleanup for a Markdown editor, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).
A Rust port of WeaveForge's TypeScript paste pipeline, giving the same results.
Offsets are byte offsets into a `&str`; lengths the TypeScript compared against a
limit are counted in UTF-16 units, as JS `.length` does.

| Module | What |
| --- | --- |
| `clean_pasted_text` | The pipeline: runs each rule `paste_settings` allows |
| `pdf_text`, `wrapped_text` | Repair text copied out of a PDF and rejoin hard-wrapped lines |
| `url_cleanup`, `tracking_parameters` | Strip tracking parameters off pasted links |
| `scholarly_links`, `markdown_link` | Link a bare DOI or arXiv id to its resolver; Markdown link labels for pasted URLs |
| `html_to_markdown` | Clipboard HTML to Markdown, for paste with formatting |
| `tabular_text` | A spreadsheet paste becomes a Markdown table |
| `typography`, `quote_commas`, `control_characters` | Character-level cleanups for prose |
| `markdown_ranges`, `text_range` | The syntax, data and verbatim spans of a document that a rule must not touch |

## Use

```toml
[dependencies]
wf-paste = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-paste` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
