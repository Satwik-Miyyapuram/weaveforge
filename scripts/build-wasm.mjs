/**
 * Builds crates/wf-wasm for the browser and Node: cargo compiles it to
 * wasm32 with the size-tuned `wasm-release` profile, then wasm-bindgen writes
 * the JS glue and .d.ts to packages/wf-wasm/pkg. The pkg is git-ignored:
 * `npm run generate` builds it, and the web app's predev, prebuild and pretest
 * hooks run this before anything imports it.
 *
 * Panic locations carry source paths, so the cargo home and checkout paths are
 * remapped to keep the builder's home directory out of the shipped module.
 *
 * The wasm-bindgen CLI must be the exact version of the wasm-bindgen crate in
 * Cargo.lock, or the glue and the module disagree at runtime; this checks
 * before building.
 *
 *     npm run build:wasm
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  WASM_PKG_DIR,
  cliVersion,
  lockedVersion,
  remapFlags,
  wasmArtifactPath,
  wasmOptArgs,
  wasmProfile,
} from "./lib/wasm-build.mjs";
import {
  buildFingerprint,
  defaultArtifactCacheDir,
  isBuildCurrent,
  restoreCachedArtifacts,
  saveCachedArtifacts,
  writeBuildStamp,
} from "./lib/build-stamp.mjs";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (cmd, args, stdio, env = process.env) =>
  spawnSync(cmd, args, { cwd: repoRoot, stdio, encoding: "utf8", env });

// wasm-opt is opt-in: -Os/-Oz/-O2 raised the gzipped module by ~300 KB
// (2525.7 -> 2826.7 KB gz) and broke wasm:budget.
const wantWasmOpt = process.env.WF_WASM_OPT === "1";
const optProbe = wantWasmOpt ? run("wasm-opt", ["--version"], ["ignore", "pipe", "ignore"]) : null;
const hasWasmOpt = optProbe !== null && !optProbe.error && optProbe.status === 0;
const profile = wasmProfile(process.env);
const artifactRel = wasmArtifactPath(profile);
const pkgDir = path.join(repoRoot, WASM_PKG_DIR);
const stampFile = path.join(pkgDir, ".stamp.json");
const outputFiles = ["wf_wasm_bg.wasm", "wf_wasm.js", "wf_wasm.d.ts"];
function mergeEncodedRustflags(env, extraFlags) {
  const existing = env.CARGO_ENCODED_RUSTFLAGS
    ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
    : env.RUSTFLAGS
      ? env.RUSTFLAGS.trim().split(/\s+/).filter(Boolean)
      : [];
  return [...existing, ...extraFlags].join("\x1f");
}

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
    // The pinned compiler changes the module too.
    "rust-toolchain.toml",
    "crates/wf-wasm/Cargo.toml",
    "crates/wf-wasm/src",
    "crates/wf-core/Cargo.toml",
    "crates/wf-core/src",
    "crates/wf-ink/Cargo.toml",
    "crates/wf-ink/src",
    "scripts/build-wasm.mjs",
    "scripts/lib/wasm-build.mjs",
    "scripts/lib/build-stamp.mjs",
  ].map((p) => path.join(repoRoot, p)),
  keys: {
    WF_WASM_OPT: process.env.WF_WASM_OPT ?? "",
    profile,
    wasmOpt: String(hasWasmOpt),
    lockClosure: lockedClosureHash(path.join(repoRoot, "Cargo.lock"), "wf-wasm"),
    CARGO_ENCODED_RUSTFLAGS: process.env.CARGO_ENCODED_RUSTFLAGS ?? "",
    RUSTFLAGS: process.env.RUSTFLAGS ?? "",
  },
});
const outputs = outputFiles.map((f) => path.join(pkgDir, f));
if (isBuildCurrent({ stampFile, fingerprint, outputs })) {
  console.log(`build-wasm: up to date (stamp hit, ${profile}) — ${WASM_PKG_DIR}`);
  process.exit(0);
}

const cacheDir = defaultArtifactCacheDir("wasm");
const optionalDirs = ["snippets"];
if (restoreCachedArtifacts({ cacheDir, fingerprint, files: outputFiles, optionalDirs, destDir: pkgDir })) {
  writeBuildStamp({ stampFile, fingerprint });
  console.log(`build-wasm: restored from local cache (${profile}) — ${WASM_PKG_DIR}`);
  process.exit(0);
}

const want = lockedVersion(readFileSync(path.join(repoRoot, "Cargo.lock"), "utf8"), "wasm-bindgen");
if (want === null) {
  console.error("FAIL: wasm-bindgen is not in Cargo.lock.");
  process.exit(1);
}

const probe = run("wasm-bindgen", ["--version"], ["ignore", "pipe", "ignore"]);
const got = probe.error || probe.status !== 0 ? null : cliVersion(probe.stdout);
if (got !== want) {
  console.error(
    `FAIL: need wasm-bindgen CLI ${want} (found ${got ?? "none"}). Install: cargo install --locked wasm-bindgen-cli --version =${want}`,
  );
  process.exit(1);
}

const cargo = run(
  "cargo",
  ["build", "-p", "wf-wasm", "--target", "wasm32-unknown-unknown", "--profile", profile, "--locked"],
  "inherit",
  {
    ...process.env,
    // Encoded flags win over RUSTFLAGS and keep paths with spaces intact; preserve caller flags.
    CARGO_ENCODED_RUSTFLAGS: mergeEncodedRustflags(
      process.env,
      remapFlags(process.env.CARGO_HOME ?? path.join(homedir(), ".cargo"), repoRoot),
    ),
  },
);
if (cargo.error || cargo.status !== 0) {
  console.error("FAIL: cargo build of wf-wasm failed.");
  process.exit(1);
}

const bindgen = run(
  "wasm-bindgen",
  [
    // CARGO_TARGET_DIR moves cargo's output, so look for the module there.
    path.join(process.env.CARGO_TARGET_DIR ?? "target", artifactRel),
    "--target",
    "web",
    "--out-dir",
    WASM_PKG_DIR,
    "--remove-name-section",
    "--remove-producers-section",
  ],
  "inherit",
);
if (bindgen.error || bindgen.status !== 0) {
  console.error("FAIL: wasm-bindgen failed.");
  process.exit(1);
}

// Strip line-anchored JSDoc block comments from wf_wasm.js (wf_wasm.d.ts keeps
// all TypeScript docs) to save ~90 KB gzipped of generated glue overhead.
const jsFile = path.join(repoRoot, WASM_PKG_DIR, "wf_wasm.js");
const rawJs = readFileSync(jsFile, "utf8");
const strippedJs = rawJs.replace(/^[ \t]*\/\*\*[\s\S]*?\*\/[ \t]*\r?\n/gm, "");
if (strippedJs.length < rawJs.length) {
  writeFileSync(jsFile, strippedJs);
}

const wasmFile = path.join(repoRoot, WASM_PKG_DIR, "wf_wasm_bg.wasm");
if (wantWasmOpt) {
  if (!hasWasmOpt) {
    console.log("NOTE: wasm-opt not found on PATH; skipping post-bindgen size pass.");
  } else {
    const beforeBytes = statSync(wasmFile).size;
    const opt = run("wasm-opt", wasmOptArgs(wasmFile), "inherit");
    if (opt.error || opt.status !== 0) {
      console.error("FAIL: wasm-opt failed.");
      process.exit(1);
    }
    const afterBytes = statSync(wasmFile).size;
    console.log(`wasm-opt -Os: ${beforeBytes} -> ${afterBytes} bytes (${beforeBytes - afterBytes} saved)`);
  }
}

saveCachedArtifacts({ cacheDir, fingerprint, files: outputFiles, optionalDirs, srcDir: pkgDir });
writeBuildStamp({ stampFile, fingerprint });
console.log(`OK: built ${WASM_PKG_DIR} (${profile}, wasm-bindgen ${want})`);
