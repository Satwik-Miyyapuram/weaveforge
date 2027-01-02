#!/usr/bin/env node
/**
 * Source hygiene checks for CI / pre-PR.
 *
 * Each rule here exists because the repo has already been bitten by it once.
 * The corresponding prose lives in docs/building/dev.md § Source hygiene (enforced) —
 * when a rule changes, change both.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { boundsArrayLength } from "./lib/array-bounds.mjs";
import { findUnboundWebGlobals } from "./lib/unbound-web-globals.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Tracked files, POSIX-separated, minus build output. `-z` keeps a name with a
 * space or non-ASCII letter as written; without it git quotes the name, the
 * quoted path does not exist on disk, and the file is silently never checked.
 */
function tracked(...globs) {
  return execFileSync("git", ["ls-files", "-z", "--", ...globs], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1e8,
  })
    .split("\0")
    .filter((f) => f && !f.includes("/dist/") && fs.existsSync(path.join(root, f)));
}

const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

/**
 * Of these paths, the ones git is told to ignore. Exits 1 when none match.
 *
 * That exit 1 is a real answer — "none of these is ignored" — not a failure, so
 * it is the one case this returns empty for. Everything else is rethrown: a git
 * that refuses to run leaves every candidate unexplained, which would report a
 * pile of existing docs as broken paths and send the reader looking for a rename
 * that never happened. A blanket `catch { return []; }` here was the same shape
 * of over-forgiving catch the ripgrep gates were just fixed for, so it is gone.
 */
function checkIgnore(paths) {
  if (!paths.length) return [];
  try {
    return execFileSync("git", ["check-ignore", "--stdin"], {
      cwd: root,
      encoding: "utf8",
      input: paths.join("\n"),
    })
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}
const failures = [];

function fail(rule, lines, fix) {
  failures.push({ rule, lines, fix });
}

// ---------------------------------------------------------------------------
// 1. Sources stay text, so git and grep can see them.
//
// A literal control byte anywhere in a file makes git classify the whole file
// as binary: it disappears from `git grep`, and its diffs stop rendering. Two
// files had already gone invisible this way, both from a control-character
// range typed literally into a regex.
// ---------------------------------------------------------------------------
{
  const offenders = [];
  for (const f of tracked("*.ts", "*.tsx", "*.mjs", "*.js", "*.py", "*.css", "*.md", "*.json")) {
    const bytes = fs.readFileSync(path.join(root, f));
    for (const b of bytes) {
      // Everything below space except tab/newline/carriage return, plus DEL.
      if (b < 9 || (b >= 11 && b <= 12) || (b >= 14 && b <= 31) || b === 127) {
        offenders.push(f);
        break;
      }
    }
  }
  if (offenders.length) {
    fail(
      "literal control characters make a file binary to git and invisible to grep",
      offenders,
      'write them as escapes instead: "\\u0000", /[\\u0000-\\u001f]/',
    );
  }
}

// ---------------------------------------------------------------------------
// 2. A file that outgrows itself becomes a folder.
//
// Past this size a file is no longer one thing, and every reader pays to find
// out which part they came for. The allowlist is not an exemption forever —
// it is the list of files still owed a split.
// ---------------------------------------------------------------------------
const MAX_FILE_LINES = 800;

/** Still over the cap, with the reason it has not been split yet. */
const OVERSIZED_ALLOWED = new Map([
  [
    "apps/web/src/features/reader/ui/pdf-reader/pdf-reader.tsx",
    "its handlers close over ~15 refs and setters; splitting them would move the tangle, not undo it",
  ],
  [
    "apps/web/src/features/ink/ui/ink-host.tsx",
    "ink is frozen for the release; the split waits for the wf-ink crate move so the pen path changes once",
  ],
]);

/** Upstream files the app overrides, kept as upstream wrote them so they still diff cleanly. */
const VENDORED = ["apps/web/src/features/report/ol-host/overrides/"];
const vendored = (f) => VENDORED.some((p) => f.startsWith(p));

{
  const over = [];
  const stale = [];
  const sources = tracked("apps", "packages").filter(
    (f) => /^(apps|packages)\/[^/]+\/src\//.test(f) && /\.tsx?$/.test(f),
  );
  for (const f of sources) {
    const lines = read(f).split("\n").length;
    if (lines > MAX_FILE_LINES && !OVERSIZED_ALLOWED.has(f) && !vendored(f)) over.push(`${f} (${lines} lines)`);
  }
  for (const f of OVERSIZED_ALLOWED.keys()) {
    if (!fs.existsSync(path.join(root, f)) || read(f).split("\n").length <= MAX_FILE_LINES) {
      stale.push(f);
    }
  }
  if (over.length) {
    fail(
      `source files over ${MAX_FILE_LINES} lines`,
      over,
      "split into a folder of modules named for the pieces, with an index.ts (see docs/building/design.md § 3.2.2)",
    );
  }
  if (stale.length) {
    fail(
      "allowlisted as oversized but no longer are",
      stale,
      "delete the entry from OVERSIZED_ALLOWED in scripts/check-hygiene.mjs",
    );
  }
}

// ---------------------------------------------------------------------------
// 3. Tests sit where their subject sits.
//
// `packages/core/test/` was 132 flat files, and finding the tests for one area
// meant knowing their names. Core tests now mirror `src/`; app tests live in a
// `test/` folder beside the code they exercise.
// ---------------------------------------------------------------------------
{
  // Listed by prefix rather than by a `**` glob: git's `**` wants at least one
  // directory, so the flat files this rule exists to catch never matched it.
  const coreTests = tracked("packages/core/test").filter((f) => f.endsWith(".test.ts"));

  const flat = coreTests.filter((f) => f.split("/").length === 4); // packages/core/test/<file>
  if (flat.length) {
    fail(
      "core tests sitting flat in test/ rather than under the src area they exercise",
      flat,
      "move to packages/core/test/<area>/ mirroring packages/core/src/<area>/",
    );
  }

  const unmirrored = coreTests
    .filter((f) => f.split("/").length > 4)
    .filter((f) => {
      const area = f.split("/").slice(3, -1).join("/");
      return !fs.existsSync(path.join(root, "packages/core/src", area));
    });
  if (unmirrored.length) {
    fail(
      "core test folders with no matching folder under src/",
      unmirrored,
      "rename the test folder to the src area it mirrors, or move the tests to the one that fits",
    );
  }

  const looseAppTests = tracked("apps")
    .filter((f) => /^apps\/[^/]+\/src\//.test(f) && /\.test\.tsx?$/.test(f))
    .filter((f) => !f.includes("/test/"));
  if (looseAppTests.length) {
    fail(
      "app tests outside a test/ folder",
      looseAppTests,
      "move to a test/ folder beside the module under test",
    );
  }
}

// ---------------------------------------------------------------------------
// 4. A request body's array is bounded before it is walked.
//
// Two routes took an array straight from the body and awaited one database
// round trip per element. The number of round trips one request can buy has to
// be a constant in the code, not a number the caller picks.
//
// The rule used to accept any `.length >` at all, which is not a bound: a route
// whose only comparison was `if (toInsert.length > 0)` passed while the cap two
// lines above it could be deleted without the gate noticing. It now wants the
// comparison that actually bounds the array — `.length` against a NAME in caps
// or a numeric literal. `> 0` and `=== 0` are emptiness tests, not limits, and
// are ignored; comparing against `someConfig.maxItems` would also be a real
// bound but not one this rule can tell from an ordinary field access, so the
// convention the message states is the one the gate can check.
// ---------------------------------------------------------------------------

{
  const unbounded = tracked("apps/web/src/app/api").filter((f) => {
    if (!f.endsWith("/route.ts")) return false;
    const src = read(f);
    if (!src.includes("Array.isArray")) return false;
    return !boundsArrayLength(src);
  });
  if (unbounded.length) {
    fail(
      "API routes that accept an array from the body without capping its length",
      unbounded,
      "compare .length against a named constant (MAX_*) or a numeric literal and answer 400 over the cap (see apps/web/src/storage/signed-url-limits.ts)",
    );
  }
}

// ---------------------------------------------------------------------------
// 5. A path a doc names is a path that exists.
//
// Renames and deletions do not touch prose, so docs quietly accumulate paths
// into files that were removed many commits ago. Two plans had drifted far
// enough that a reader following them landed on nothing at all.
//
// Only backticked repo-rooted paths count, and only in docs describing the code
// as it stands: a doc may propose a file that does not exist yet, so a line that
// introduces one is left alone.
// ---------------------------------------------------------------------------
{
  const REPO_PATH = /`((?:apps|packages|plugins|python|supabase|db|scripts)\/[A-Za-z0-9_.\/-]+)`/g;
  const PROPOSES = /\b(?:new|creates?|adds?|proposed?|would|will|when scheduled)\b/i;
  const missing = [];
  for (const doc of tracked("docs/**/*.md", "*.md")) {
    // Completed plans, and files that say outright they are records of what
    // was, are expected to name paths that are gone. Their banner is what stops
    // a reader believing them; a second warning here would say nothing new.
    if (doc.includes("/completed/") || /^>\s+\*\*(?:Historical|Predates)/m.test(read(doc))) continue;
    read(doc).split("\n").forEach((line, index) => {
      // A doc may elide the middle of a long path for readability.
      if (line.includes("/...")) return;
      if (PROPOSES.test(line)) return;
      for (const [, found] of line.matchAll(REPO_PATH)) {
        const target = found.replace(/\/$/, "");
        // Prose quotes import specifiers as often as file names, and those
        // carry no extension.
        const candidates = [target, target + ".ts", target + ".tsx", target + ".mjs"];
        if (candidates.some((candidate) => fs.existsSync(path.join(root, candidate)))) continue;
        missing.push(doc + ":" + (index + 1) + " " + target);
      }
    });
  }
  // A path git is told to ignore is one the reader is meant to create — a doc
  // naming `.env.local` is right, and the file is absent on a clean checkout by
  // design. Asked once for the whole set rather than once per path. Each path is
  // also asked as a directory (`dir/`), since a `dir/` pattern does not match an
  // absent path without the slash: an unbuilt output folder is still ignored.
  const missingPaths = missing.map((line) => line.split(" ")[1]);
  const ignored = new Set(
    checkIgnore(missingPaths.flatMap((p) => [p, `${p}/`])).map((p) => p.replace(/\/$/, "")),
  );
  const unexplained = missing.filter((line) => !ignored.has(line.split(" ")[1]));
  if (unexplained.length) {
    fail(
      "docs naming a path that does not exist",
      unexplained,
      "point the doc at what is there now, or mark the file historical if it is a record rather than a guide",
    );
  }
}

// ---------------------------------------------------------------------------
// 6. Never pass unbound WebIDL globals (`globalThis.fetch`, `window.setTimeout`, ...)
//    as function values.
//
// Node.js (Undici) accepts calling a detached `globalThis.fetch` through another
// receiver (`opts.fetchFn(...)`, `this.fetchFn(...)`), whereas Chromium and
// WebView2 enforce WebIDL brand checks and throw `Illegal invocation` at runtime.
// Wrap in an arrow function (`(...args) => fetch(...args)`) or `.bind(globalThis)`.
// ---------------------------------------------------------------------------
{
  const ALLOWED_PATCHERS = new Set([
    "apps/web/src/lib/error-report/request-log.ts",
  ]);
  const offenders = [];
  const webSources = tracked("apps/web/src", "packages").filter(
    (f) =>
      /^(?:apps\/web|packages\/[^/]+)\/src\//.test(f) &&
      /\.tsx?$/.test(f) &&
      !f.includes("/test/") &&
      !/\.test\.tsx?$/.test(f) &&
      !vendored(f) &&
      !ALLOWED_PATCHERS.has(f),
  );
  for (const f of webSources) {
    for (const hit of findUnboundWebGlobals(read(f))) {
      offenders.push(`${f}:${hit.line} (${hit.match})`);
    }
  }
  if (offenders.length) {
    fail(
      "unbound WebIDL global methods passed as values (throws Illegal invocation in Chromium/WebView2)",
      offenders,
      "wrap in an arrow function — e.g. `(...args) => fetch(...args)` — or bind explicitly with `.bind(globalThis)`",
    );
  }
}

// ---------------------------------------------------------------------------

if (failures.length) {
  for (const { rule, lines, fix } of failures) {
    console.error(`FAIL: ${rule}`);
    for (const line of lines) console.error(`  ${line}`);
    console.error(`  fix: ${fix}\n`);
  }
  console.error("See docs/building/dev.md § Source hygiene (enforced).");
  process.exit(1);
}

console.log("check:hygiene passed");
