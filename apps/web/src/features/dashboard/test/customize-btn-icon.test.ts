/** Home's header: Quick add is the one +▾ button other pages use, and ⋯ holds Customize. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/dashboard-edit-bar.tsx", import.meta.url)), "utf8");

test("Quick add is one +▾ button, Customize is a ghost button, and Reset sits in edit mode", () => {
  assert.match(src, /<AddMenu\s+label="Quick add"/);
  assert.doesNotMatch(src, /<AddButton|More ways to add/);
  assert.match(src, />\s*Customize\s*</);
  assert.match(src, />\s*Reset layout\s*</);
  assert.doesNotMatch(src, /dashboard-customize-btn/);
});

test("edit mode shows Add card and Done", () => {
  assert.match(src, />\s*Add card\s*</);
  assert.match(src, /variant="primary" onClick=\{onDone\}/);
});
