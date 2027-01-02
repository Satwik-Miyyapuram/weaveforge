/**
 * Generates `packages/wf-wasm/src/bindings.ts` from Rust types (`wf-bindings`),
 * using input-hash stamping and a local content-addressed artifact cache so
 * unchanged checkouts, branch switches, and worktrees skip Cargo compilation.
 *
 *     npm run bindings
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  buildFingerprint,
  defaultArtifactCacheDir,
  isBuildCurrent,
  restoreCachedArtifacts,
  saveCachedArtifacts,
  writeBuildStamp,
} from "./lib/build-stamp.mjs";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(repoRoot, "packages/wf-wasm/src");
const outputFile = "bindings.ts";
const outputPath = path.join(outDir, outputFile);
const stampFile = path.join(repoRoot, "packages/wf-wasm/pkg/.bindings-stamp.json");

const fingerprint = buildFingerprint({
  root: repoRoot,
  inputs: [
    "Cargo.lock",
    "Cargo.toml",
    "rust-toolchain.toml",
    "crates/wf-bindings/Cargo.toml",
    "crates/wf-bindings/src",
    "crates/wf-core/Cargo.toml",
    "crates/wf-core/src",
    "crates/wf-ink/Cargo.toml",
    "crates/wf-ink/src",
    "scripts/build-bindings.mjs",
    "scripts/lib/build-stamp.mjs",
  ].map((p) => path.join(repoRoot, p)),
});

if (isBuildCurrent({ stampFile, fingerprint, outputs: [outputPath] })) {
  console.log("build-bindings: up to date (stamp hit) — packages/wf-wasm/src/bindings.ts");
  process.exit(0);
}

const cacheDir = defaultArtifactCacheDir("bindings");
if (restoreCachedArtifacts({ cacheDir, fingerprint, files: [outputFile], destDir: outDir })) {
  writeBuildStamp({ stampFile, fingerprint });
  console.log("build-bindings: restored from local cache — packages/wf-wasm/src/bindings.ts");
  process.exit(0);
}

const cargo = spawnSync("cargo", ["run", "-p", "wf-bindings", "--locked"], {
  cwd: repoRoot,
  stdio: "inherit",
  encoding: "utf8",
});
if (cargo.error || cargo.status !== 0) {
  console.error("FAIL: cargo run -p wf-bindings failed.");
  process.exit(1);
}

saveCachedArtifacts({ cacheDir, fingerprint, files: [outputFile], srcDir: outDir });
writeBuildStamp({ stampFile, fingerprint });
console.log("OK: generated packages/wf-wasm/src/bindings.ts");
