# wf-reader-analysis

PDF text analysis over the text runs pdf.js returns, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).
A Rust port of WeaveForge's TypeScript reader analysis, giving the same results.
It reads text, never renders: give it the runs and links of each page.

| Module | What |
| --- | --- |
| `lines` | Text lines from pdf.js runs, column detection and running-head keys |
| `running_heads` | Repeated headers, footers and page numbers removed |
| `headings`, `outline` | Heading detection and an inferred outline for PDFs with no bookmarks |
| `reference_section`, `bibliography` | Find the bibliography and split it into entries with parsed fields |
| `citation_style`, `citations`, `citation_assembly`, `citation_matcher`, `pdf_links` | Find in-text citations (`[n]` or `(Author year)`), match them to entries and to PDF rectangles |
| `figure_mentions` | Figure, table, equation, section and algorithm mentions, each resolved to the caption or heading that names it |
| `document_analysis` | The full pass over a document |
| `text`, `types` | Shared text helpers and the analysis types |

## Use

```toml
[dependencies]
wf-reader-analysis = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-reader-analysis` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
