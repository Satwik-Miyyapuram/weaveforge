# wf-text-merge

Line diff and three-way text merge, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).
A Rust port of WeaveForge's TypeScript merge, giving the same results.

| Module | What |
| --- | --- |
| `text_diff` | `diff_body` line diff with hunks, `merge_hunks` per-hunk picks, git-style conflict markers (`write_conflict_markers`, `has_conflict_markers`) |
| `text_merge` | `merge_text`: diff3 merge of two copies edited from one base; `merge_blocks` and `resolve_blocks` let a user pick per conflict |

A run only one side changed takes that side; a run both changed the same way
takes it once; a run both changed differently is a conflict. `\r\n` and `\r`
read as `\n`, so merged text always uses `\n`.

## Use

```toml
[dependencies]
wf-text-merge = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-text-merge` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
