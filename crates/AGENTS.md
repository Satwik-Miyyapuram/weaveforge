# crates

Rust workspace crates: `wf-core`, `wf-store`, `wf-wasm`, `wf-bindings`, `wf-ink`.

- **Scoped test:** `cargo test -p <crate> -j1`.
- **Local Rust gates:** `npm run check:rust -- --local` (fmt, clippy, nextest, doctest, deny).
- **After changing exported types or WASM APIs:** run `npm run generate:rust` and `npm test --workspace @weaveforge/wasm`.
