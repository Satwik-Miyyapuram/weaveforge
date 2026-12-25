#!/usr/bin/env bash
# Vercel install step. packages/wf-wasm/pkg is not committed, so the web build
# compiles crates/wf-wasm and the build image needs Rust and the wasm-bindgen CLI.
# rust-toolchain.toml picks the toolchain and the wasm32 target; the CLI version
# comes from Cargo.lock, which build-wasm.mjs checks again.
set -euo pipefail
# Vercel may run this from the project Root Directory (apps/web); work from the repo root.
cd "$(dirname "$0")/.."

# The Vercel image already ships rustup under /rust (CARGO_HOME); install it only if missing.
bin="${CARGO_HOME:-$HOME/.cargo}/bin"
if ! command -v rustup >/dev/null; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
fi
export PATH="$bin:$PATH"
rustup toolchain install

wb=$(grep -A1 '^name = "wasm-bindgen"$' Cargo.lock | sed -n 's/^version = "\(.*\)"$/\1/p')
arch=$(uname -m)
if [ "$arch" != "x86_64" ]; then
  echo "FAIL: scripts/vercel-install.sh requires x86_64 Linux (got $arch)." >&2
  exit 1
fi
dir="wasm-bindgen-$wb-x86_64-unknown-linux-musl"
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl --proto '=https' --tlsv1.2 -sSfL \
  "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$wb/$dir.tar.gz" \
  -o "$archive"

# Pinned SHA-256 for wasm-bindgen-0.2.129-x86_64-unknown-linux-musl.tar.gz.
# Update when bumping wasm-bindgen in Cargo.lock (or pass WASM_BINDGEN_SHA256).
WASM_BINDGEN_SHA256="${WASM_BINDGEN_SHA256:-}"
if [ "$wb" = "0.2.129" ] && [ -z "$WASM_BINDGEN_SHA256" ]; then
  WASM_BINDGEN_SHA256="82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e"
fi
if [ -n "$WASM_BINDGEN_SHA256" ]; then
  printf '%s  %s\n' "$WASM_BINDGEN_SHA256" "$archive" | sha256sum -c -
else
  echo "FAIL: no pinned SHA-256 for wasm-bindgen $wb; update scripts/vercel-install.sh or set WASM_BINDGEN_SHA256." >&2
  exit 1
fi
mkdir -p "$bin"
tar -xzf "$archive" -C "$bin" --strip-components=1 "$dir/wasm-bindgen"

# ci installs exactly what package-lock.json pins, like the CI workflows.
npm ci
