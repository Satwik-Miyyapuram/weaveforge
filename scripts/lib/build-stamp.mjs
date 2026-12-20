/**
 * Input-hash stamps for the prebuild/predev scripts, so a second run with the
 * same inputs skips the work. A script hashes its inputs into a fingerprint,
 * asks `isBuildCurrent`, and on a miss builds and then calls `writeBuildStamp`.
 *
 * `WF_FORCE_REBUILD=1` makes every stamp miss.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
