/** The one-off legacy repairs load when they run, not with every screen's first load. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const CALLERS = [
  "../file-note-repo.ts",
  "../../../papers/infrastructure/file-paper-repository.ts",
  "../../../papers/infrastructure/paper-id-strip.ts",
];

test("no repo imports a legacy repair at the top", () => {
  for (const rel of CALLERS) {
    assert.doesNotMatch(source(rel), /^import [^;]*from "[^"]*(legacy-image-move|ink-page-rename|stranded-paper-files)";/m, rel);
  }
});

test("each repair is imported where it runs", () => {
  assert.match(source(CALLERS[0]!), /await import\("\.\/legacy-image-move"\)/);
  assert.match(source(CALLERS[0]!), /await import\("\.\/ink-page-rename"\)/);
  assert.match(source(CALLERS[1]!), /import\("@\/features\/notes\/infrastructure\/legacy-image-move"\)/);
  assert.match(source(CALLERS[1]!), /await import\("@\/features\/notes\/infrastructure\/ink-page-rename"\)/);
  assert.match(source(CALLERS[2]!), /await import\("\.\/stranded-paper-files"\)/);
});
