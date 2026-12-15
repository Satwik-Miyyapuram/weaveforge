/**
 * Card menu uses the same horizontal ⋯ icon as the page-head "More actions".
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const source = readFileSync(
  fileURLToPath(new URL("../card-menu.tsx", import.meta.url)),
  "utf8",
);

test("card menu icon draws three horizontal dots", () => {
  assert.ok(source.includes('import { MoreIcon } from "./view-icons";'));
  assert.ok(source.includes("<MoreIcon"));
  assert.ok(!source.includes("KebabIcon"));
  assert.ok(!source.includes('cy="5"'));
});
