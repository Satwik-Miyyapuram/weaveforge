#!/usr/bin/env node
/**
 * Offline pre-push check runner.
 *
 * Runs all validation gates locally before git push hits GitHub:
 * 1. desktop.ini purge
 * 2. Architecture map & docs regeneration (docs:generate; verified in check:boundaries below)
 * 3. Commit DCO sign-offs (check:dco)
 * 4. Architectural & code boundaries (check:boundaries - 11 gates)
 * 5. Generate the bindings and WASM package (generate:rust), then its tests, size budget and typecheck
 * 6. Linter (lint)
 * 7. Bundle budget (bundle:budget, when a .next build manifest exists)
 * 8. Memory budgets (test:memory, ~5 s)
 * 9. Design page guards (test:e2e:design: targets and overflow, D20 G5/G6)
 * 10. Rust gates (check:rust --local: fmt, clippy, nextest, doctest, deny; scripts/lib/rust-gates.mjs)
 */
import { execFileSync, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GENERATED_DOCS } from "./lib/generated-docs.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function run(cmd, desc) {
  console.log(`\n==> [pre-push] ${desc}...`);
  try {
    execSync(cmd, { cwd: root, stdio: "inherit" });
  } catch {
    console.error(`\n[pre-push] FAILED: ${desc} (${cmd})`);
    process.exit(1);
  }
}

function runFile(file, args, desc) {
  console.log(`\n==> [pre-push] ${desc}...`);
  try {
    execFileSync(file, args, { cwd: root, stdio: "inherit" });
  } catch {
    console.error(`\n[pre-push] FAILED: ${desc} (${file} ${args.join(" ")})`);
    process.exit(1);
  }
}

// 1. Purge any rogue desktop.ini files
runFile(process.execPath, ["scripts/clean-desktop-ini.mjs"], "Cleaning rogue desktop.ini files");

// 2. Ensure docs are fresh. The pre-commit hook leaves them alone (their line
// counts change with every commit), so they are regenerated here and, when
// stale, committed on their own. A push cannot pick up a commit made during
// it, so the push stops and asks to be run again. (`check:boundaries` below
// runs `check:docs` once.)
run("npm run docs:generate", "Regenerating architecture docs");
if (execFileSync("git", ["status", "--porcelain", "--", ...GENERATED_DOCS], { cwd: root, encoding: "utf8" }).trim()) {
  runFile("git", ["commit", "-q", "-s", "-m", "docs: regenerate generated blocks", "--", ...GENERATED_DOCS], "Committing regenerated docs");
  console.error("\n[pre-push] Docs were out of date and are now committed. Run git push again.");
  process.exit(1);
}

// 3. DCO check against origin/main (or upstream)
let baseSha = "origin/main";
try {
  execFileSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: root, stdio: "ignore" });
} catch {
  baseSha = "HEAD~1";
}
runFile(process.execPath, ["scripts/check-dco.mjs", baseSha, "HEAD"], `Checking DCO sign-offs (${baseSha}..HEAD)`);

// 4. Boundary gates (SOLID, DRY, API routes, UI, contrast, hygiene, MCP, Android, CI parity)
run("npm run check:boundaries", "Running architectural boundary gates");

// 5. Generate the git-ignored bindings, WASM package and docs map as CI does,
// typecheck below run against this checkout's Rust.
run("npm run generate", "Generating the bindings, the WASM package and the docs map");
run("npm test --workspace @weaveforge/wasm", "Testing the WASM package");
run("npm run wasm:budget", "Checking the WASM size budget");
run("npm run typecheck", "Typechecking all workspace packages");

// 6. Linter
run("npm run lint", "Running linter");

// 7. Bundle budget (if a web build exists; `next dev` leaves a .next with no manifest)
if (existsSync(path.join(root, "apps/web/.next/build-manifest.json"))) {
  run("npm run bundle:budget", "Checking bundle budget");
}

// 8. Memory budgets: local database RSS and ink page open/close leaks
run("npm run test:memory", "Checking memory budgets");

// 9. Design page guards: targets and clipped text on planted pages. The real
// screens are checked in the Dev app by test:e2e:desktop.
run("npm run test:e2e:design --workspace @weaveforge/web", "Checking design page guards (D20 G5/G6)");

// 10. Rust gates for crates/, the same script CI runs.
run("npm run check:rust -- --local", "Running Rust gates (offline; advisories run in CI)");

console.log("\n==> [pre-push] All offline pre-push checks PASSED cleanly!\n");
