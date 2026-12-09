# wf-js-parity

JavaScript semantics in Rust, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).
When a Rust port must give the same answer as its TypeScript twin, the places
where Rust and JS differ live here.

| Module | What |
| --- | --- |
| `js_math` | `Math.round` (ties toward +infinity), `Math.hypot` as V8 computes it, and `Math.min` / `Math.max` (NaN wins, signed zeros), so results match the browser bit for bit |
| `js_text` | JS whitespace (`\s`) and `trim()`, UTF-16 string order, `\p{L}` / `\p{N}` letter-or-number, and `String.length` in UTF-16 code units |
| `js_regex` | Compile a regex whose `\s` matches what JS `\s` matches (regex-lite's `\s` is ASCII only) |

## Use

```toml
[dependencies]
wf-js-parity = "0.1"
```

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-js-parity` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
