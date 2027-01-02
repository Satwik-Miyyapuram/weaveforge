/**
 * Generates `packages/wf-wasm/src/bindings.ts` from Rust types (`wf-bindings`),
 * using input-hash stamping and a local content-addressed artifact cache so
 * unchanged checkouts, branch switches, and worktrees skip Cargo compilation.
 *
 *     npm run bindings
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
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

function lockedClosureHash(lockFile, rootName) {
  if (!existsSync(lockFile)) return "missing";
  const lockText = readFileSync(lockFile, "utf8");
  const blocks = lockText.split(/\r?\n(?=\[\[package\]\]\r?\n)/).filter((b) => b.startsWith("[[package]]"));
  const byKey = new Map();
  const byName = new Map();
  for (const raw of blocks) {
    const block = raw.replace(/\r\n/g, "\n").trim();
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    if (!name || !version) continue;
    const depsBlock = /^dependencies = \[([\s\S]*?)\]/m.exec(block)?.[1] ?? "";
    const deps = [...depsBlock.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const entry = { key: `${name} ${version}`, block, deps };
    byKey.set(entry.key, entry);
    const list = byName.get(name) ?? [];
    list.push(entry);
    byName.set(name, list);
  }
  const roots = byName.get(rootName);
  if (!roots?.length) return createHash("sha256").update(lockText).digest("hex");
  const visited = new Map();
  const stack = [...roots];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (visited.has(cur.key)) continue;
    visited.set(cur.key, cur.block);
    for (const dep of cur.deps) {
      const [depName, depVer] = dep.split(" ");
      const targets = depVer && byKey.has(`${depName} ${depVer}`)
        ? [byKey.get(`${depName} ${depVer}`)]
        : (byName.get(depName) ?? []);
      for (const t of targets) {
        if (!visited.has(t.key)) stack.push(t);
      }
    }
  }
  const hash = createHash("sha256");
  for (const key of [...visited.keys()].sort()) {
    hash.update(visited.get(key));
    hash.update("\0");
  }
  return hash.digest("hex");
}

const fingerprint = buildFingerprint({
  root: repoRoot,
  inputs: [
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
  keys: {
    lockClosure: lockedClosureHash(path.join(repoRoot, "Cargo.lock"), "wf-bindings"),
  },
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
