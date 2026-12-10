/** Home's header per the mock: + and ▾ as two buttons in one group, and ⋯ holding Customize. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/dashboard-edit-bar.tsx", import.meta.url)), "utf8");

test("Quick add is a + button and a ▾ menu in one group, and Customize sits in ⋯", () => {
  assert.match(src, /role="group" aria-label="Quick add"/);
  assert.match(src, /<AddButton\s+label="Quick add"/);
  assert.match(src, /ariaLabel="More ways to add"/);
  assert.match(src, /<MoreMenu/);
  assert.match(src, /label: "Customize"/);
  assert.doesNotMatch(src, /dashboard-customize-btn/);
});

test("edit mode shows Add card and Done", () => {
  assert.match(src, />\s*Add card\s*</);
  assert.match(src, /variant="primary" onClick=\{onDone\}/);
});
