/**
 * Input-hash stamps for the prebuild/predev scripts, so a second run with the
 * same inputs skips the work. A script hashes its inputs into a fingerprint,
 * asks `isBuildCurrent`, and on a miss builds and then calls `writeBuildStamp`.
 *
 * `WF_FORCE_REBUILD=1` makes every stamp miss.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Every file under `p` (or `p` itself when it is a file), sorted.
 * @param {string} p absolute path
 * @returns {string[]} absolute file paths
 */
function listFiles(p) {
  if (!statSync(p).isDirectory()) return [p];
  return readdirSync(p, { withFileTypes: true })
    .map((e) => e.name)
    .sort()
    .flatMap((name) => listFiles(path.join(p, name)));
}

/**
 * SHA-256 over the inputs' paths and contents plus extra keys. Paths are hashed
 * relative to `root` with `/` separators, so the fingerprint does not depend on
 * where the checkout lives; a missing input is hashed as missing.
 * @param {{ root: string, inputs: string[], keys?: Record<string, string> }} opts
 *   inputs: absolute files or directories (directories are walked recursively);
 *   keys: extra values that change the output, e.g. env flags or tool availability
 * @returns {string} hex digest
 */
export function buildFingerprint({ root, inputs, keys = {} }) {
  const hash = createHash("sha256");
  const rel = (p) => path.relative(root, p).split(path.sep).join("/");
  for (const input of [...inputs].sort((a, b) => rel(a).localeCompare(rel(b)))) {
    if (!existsSync(input)) {
      hash.update(`missing\0${rel(input)}\0`);
      continue;
    }
    for (const file of listFiles(input)) {
      hash.update(`file\0${rel(file)}\0`);
      hash.update(readFileSync(file));
      hash.update("\0");
    }
  }
  for (const key of Object.keys(keys).sort()) hash.update(`key\0${key}=${keys[key]}\0`);
  return hash.digest("hex");
}

/**
 * True when the stamp matches `fingerprint` and every output still exists.
 * @param {{ stampFile: string, fingerprint: string, outputs: string[] }} opts
 * @returns {boolean}
 */
export function isBuildCurrent({ stampFile, fingerprint, outputs }) {
  if (process.env.WF_FORCE_REBUILD === "1") return false;
  if (!existsSync(stampFile)) return false;
  let stamp;
  try {
    stamp = JSON.parse(readFileSync(stampFile, "utf8"));
  } catch {
    return false;
  }
  return stamp?.fingerprint === fingerprint && outputs.every((p) => existsSync(p));
}

/**
 * Write the stamp atomically (temp file, then rename), creating its directory.
 * @param {{ stampFile: string, fingerprint: string }} opts
 */
export function writeBuildStamp({ stampFile, fingerprint }) {
  mkdirSync(path.dirname(stampFile), { recursive: true });
  const tmp = `${stampFile}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ fingerprint, writtenAt: new Date().toISOString() }, null, 2)}\n`);
  renameSync(tmp, stampFile);
}

const CACHE_MARKER = ".complete";

/**
 * Default local directory for content-addressed build caches shared across
 * branches and worktrees. Override with `WF_BUILD_CACHE_DIR` or disable with
 * `WF_BUILD_CACHE=0`.
 * @param {string} namespace cache bucket name (e.g. "wasm", "bindings")
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function defaultArtifactCacheDir(namespace, env = process.env) {
  const base =
    env.WF_BUILD_CACHE_DIR ||
    path.join(env.CARGO_HOME || path.join(homedir(), ".cargo"), "wf-build-cache");
  return path.join(base, namespace);
}

/**
 * Restore cached build outputs matching `fingerprint` into `destDir`.
 * Returns `true` on a complete cache hit, `false` on miss or when caching is
 * disabled (`WF_BUILD_CACHE=0` or `WF_FORCE_REBUILD=1`).
 * @param {{ cacheDir: string, fingerprint: string, files: string[], destDir: string }} opts
 * @returns {boolean}
 */
export function restoreCachedArtifacts({ cacheDir, fingerprint, files, optionalDirs = [], destDir }) {
  if (process.env.WF_FORCE_REBUILD === "1" || process.env.WF_BUILD_CACHE === "0") return false;
  const entryDir = path.join(cacheDir, fingerprint);
  if (!existsSync(path.join(entryDir, CACHE_MARKER))) return false;
  for (const file of files) {
    if (!existsSync(path.join(entryDir, file))) return false;
  }
  try {
    mkdirSync(destDir, { recursive: true });
    for (const file of files) {
      const dest = path.join(destDir, file);
      const tmp = `${dest}.${process.pid}.tmp`;
      copyFileSync(path.join(entryDir, file), tmp);
      renameSync(tmp, dest);
    }
    for (const dir of optionalDirs) {
      const srcSub = path.join(entryDir, dir);
      const destSub = path.join(destDir, dir);
      rmSync(destSub, { recursive: true, force: true });
      if (existsSync(srcSub)) {
        cpSync(srcSub, destSub, { recursive: true });
      }
    }
    const now = new Date();
    try {
      utimesSync(entryDir, now, now);
    } catch {
      // Best-effort LRU timestamp refresh.
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Atomically store build outputs under `cacheDir/<fingerprint>/` and prune old
 * entries beyond `maxEntries` (oldest mtime first). Never throws on cache I/O
 * errors so builds remain resilient on read-only or restricted filesystems.
 * @param {{ cacheDir: string, fingerprint: string, files: string[], optionalDirs?: string[], srcDir: string, maxEntries?: number }} opts
 */
export function saveCachedArtifacts({ cacheDir, fingerprint, files, optionalDirs = [], srcDir, maxEntries = 12 }) {
  if (process.env.WF_BUILD_CACHE === "0") return;
  const entryDir = path.join(cacheDir, fingerprint);
  const tmpDir = path.join(cacheDir, `.tmp-${fingerprint}-${process.pid}`);
  try {
    mkdirSync(cacheDir, { recursive: true });
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
    for (const file of files) {
      copyFileSync(path.join(srcDir, file), path.join(tmpDir, file));
    }
    for (const dir of optionalDirs) {
      const srcSub = path.join(srcDir, dir);
      if (existsSync(srcSub)) {
        cpSync(srcSub, path.join(tmpDir, dir), { recursive: true });
      }
    }
    writeFileSync(path.join(tmpDir, CACHE_MARKER), `${new Date().toISOString()}\n`);
    if (existsSync(entryDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    } else {
      renameSync(tmpDir, entryDir);
    }
    pruneArtifactCache(cacheDir, maxEntries);
  } catch {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failure.
    }
  }
}

function pruneArtifactCache(cacheDir, maxEntries) {
  if (maxEntries <= 0) return;
  const entries = readdirSync(cacheDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".tmp-"))
    .map((e) => {
      const full = path.join(cacheDir, e.name);
      return { full, mtimeMs: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of entries.slice(maxEntries)) {
    rmSync(stale.full, { recursive: true, force: true });
  }
}
