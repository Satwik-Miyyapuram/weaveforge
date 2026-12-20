#!/usr/bin/env node
/**
 * Narrow the `third_party/overleaf` submodule to the directories the app
 * builds from, so a checkout skips the rest of Overleaf's monorepo:
 *
 * - `services/web`: the IDE source, its stylesheets, grammars and images.
 * - `libraries/o-error`, `libraries/ranges-tracker`: the libraries it imports.
 * - `.yarn/patches`: the CodeMirror patches build-overleaf-assets.mjs applies.
 *
 * Opt-in: it rewrites the submodule's working tree, so preview it first.
 *
 *     npm run setup:overleaf-sparse -- --dry-run
 *     npm run setup:overleaf-sparse
 *
 * Undo with `git -C third_party/overleaf sparse-checkout disable`.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SUBMODULE = "third_party/overleaf";
const PATHS = ["services/web", "libraries/o-error", "libraries/ranges-tracker", ".yarn/patches"];

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const args = ["-C", SUBMODULE, "sparse-checkout", "set", "--cone", ...PATHS];

if (!existsSync(join(repoRoot, SUBMODULE, ".git"))) {
  console.error(`FAIL: ${SUBMODULE} is not checked out; run git submodule update --init --filter=blob:none`);
  process.exit(1);
}

console.log(`${dryRun ? "Would run" : "Running"}: git ${args.join(" ")}`);
console.log(`Keeps in ${SUBMODULE} (plus its top-level files):`);
for (const p of PATHS) console.log(`  ${p}`);
if (dryRun) {
  console.log("Dry run: nothing changed.");
  process.exit(0);
}

const result = spawnSync("git", args, { cwd: repoRoot, stdio: "inherit" });
if (result.error || result.status !== 0) {
  console.error("FAIL: git sparse-checkout set failed.");
  process.exit(1);
}
console.log(`OK: ${SUBMODULE} is now a sparse checkout. Undo: git -C ${SUBMODULE} sparse-checkout disable`);
