/**
 * A Dev refresh skips the typecheck inside `next build`: `tsc` runs on its
 * own before a refresh, and the duplicate cost ~48 s of each one. Every other
 * build (CI, release, the web) still typechecks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(__dirname, "..", "..", "..", "..", "..");
const configUrl = pathToFileURL(path.join(repoRoot, "apps/web/next.config.mjs")).href;

async function configWith(flag: string | undefined): Promise<{ typescript?: { ignoreBuildErrors?: boolean } }> {
  const before = process.env.WEAVEFORGE_DEV_REFRESH;
  if (flag === undefined) delete process.env.WEAVEFORGE_DEV_REFRESH;
  else process.env.WEAVEFORGE_DEV_REFRESH = flag;
  try {
    return (await import(`${configUrl}?flag=${flag ?? "unset"}`)).default;
  } finally {
    if (before === undefined) delete process.env.WEAVEFORGE_DEV_REFRESH;
    else process.env.WEAVEFORGE_DEV_REFRESH = before;
  }
}

test("a build without the Dev refresh flag typechecks", async () => {
  assert.notEqual((await configWith(undefined)).typescript?.ignoreBuildErrors, true);
  assert.notEqual((await configWith("0")).typescript?.ignoreBuildErrors, true);
});

test("a Dev refresh build skips next's own typecheck", async () => {
  assert.equal((await configWith("1")).typescript?.ignoreBuildErrors, true);
});

test("only the Dev refresh script sets the flag", () => {
  const refresh = readFileSync(path.join(repoRoot, "scripts/dev-refresh.mjs"), "utf8");
  assert.match(refresh, /WEAVEFORGE_DEV_REFRESH: "1"/);
  const release = readFileSync(path.join(repoRoot, "apps/shell/scripts/build-web.mjs"), "utf8");
  assert.doesNotMatch(release, /WEAVEFORGE_DEV_REFRESH/);
});

test("a refresh builds the web before the shell, so a running Dev cannot skip it", () => {
  // The shell copy fails while Dev holds the exe; the rerun with --shell then
  // stamps Dev current, and a web step queued after the shell never ran.
  const refresh = readFileSync(path.join(repoRoot, "scripts/dev-refresh.mjs"), "utf8");
  const web = refresh.indexOf("if (wantWeb) refreshWeb();");
  const shell = refresh.indexOf("if (wantShell) refreshShell();");
  assert.ok(web >= 0 && shell >= 0 && web < shell);
});
