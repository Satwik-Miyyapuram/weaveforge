# apps/shell

Tauri Rust desktop shell + esbuild bridge.

- **Safety:** never run a Tauri build without `--config tauri.dev.json` on this machine (a bare build migrates from the installed app's data). Never touch the installed WeaveForge app or its workspace.
- **Prerequisites:** run `npm ci` at repo root before any shell `cargo` command (`build.rs` bundles the bridge with esbuild).
- **Test:** `cargo test --lib <mod>` in `apps/shell`; bridge tests via `npm run test:bridge` from repo root.
- **Dev rebuild:** `node scripts/dev-refresh.mjs --out <dev folder>` from repo root (close Dev first when the shell changes). See `../../.agents/testing.md`.
