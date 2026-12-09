# wf-text-ot

ShareJS text operations, the format Overleaf's editor speaks, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).

- `apply_op(text, op)` applies an op of insert, delete and comment components.
- `transform_x` transforms two concurrent ops against each other.

Positions are UTF-16 code units, as JavaScript strings and CodeMirror count.
Comments change no text and pass through transforms.

## Use

```toml
[dependencies]
wf-text-ot = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-text-ot` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
