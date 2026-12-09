# wf-graph

Graph view helpers for a note graph, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge).
A Rust port of WeaveForge's TypeScript graph view, giving the same results.

| Module | What |
| --- | --- |
| `graph_sizing` | Node and label sizes at a zoom, in graph units |
| `graph_timeline` | Timeline layout lanes |
| `graph_topology` | The key that tells the simulation when its layout inputs changed |
| `local_graph` | The nodes within a few hops of a seed |
| `node_colouring` | Year and link-count colour ramps and community colours |
| `graph_settings` | Graph view settings and their defaults |

## Use

```toml
[dependencies]
wf-graph = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

WeaveForge pulls this repo in as a git submodule at `crates/wf-graph`.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
