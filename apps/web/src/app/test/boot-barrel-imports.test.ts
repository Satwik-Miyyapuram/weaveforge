import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * The org barrel also re-exports OrgPanel, OrgSwitcher and SupervisionScreen.
 * A file that only needs the profile context must not import it through the
 * barrel, or those screens ride along into the boot bundle (0.9.6 S2).
 */
const src = fileURLToPath(new URL("../../", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" || name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

test("profile context is imported by file path, not through the org barrel", () => {
  const offenders = sources(src).filter((path) =>
    /import\s*\{[^}]*\b(useProfile|ProfileProvider)\b[^}]*\}\s*from\s*"@\/features\/org"/.test(readFileSync(path, "utf8")),
  );
  assert.deepEqual(offenders, []);
});
