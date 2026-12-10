/** Home's header per the mock: Quick add (+▾) and ⋯ holding Customize. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/dashboard-edit-bar.tsx", import.meta.url)), "utf8");

test("Quick add is the split +▾ button and Customize sits in ⋯", () => {
  assert.match(src, /<AddMenu\s+label="Quick add"/);
  assert.match(src, /<MoreMenu/);
  assert.match(src, /label: "Customize"/);
  assert.doesNotMatch(src, /dashboard-customize-btn/);
});

test("edit mode shows Add card and Done", () => {
  assert.match(src, />\s*Add card\s*</);
  assert.match(src, /variant="primary" onClick=\{onDone\}/);
});
