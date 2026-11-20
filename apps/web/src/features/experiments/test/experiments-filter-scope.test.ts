/** P12: the experiments status filter is kept per project, like the notes filters. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the status filter key is scoped to the current project", () => {
  const src = readFileSync(new URL("../ui/experiments-screen.tsx", import.meta.url), "utf8");
  assert.match(src, /usePersistedState<string\[\]>\(projectScopedKey\("thesis\.experiments\.status", projectId\), \[\]\)/);
  assert.match(src, /const projectId = useProject\(\)\.current\?\.id;/);
  assert.doesNotMatch(src, /usePersistedState<string\[\]>\("thesis\.experiments\.status"/);
});
