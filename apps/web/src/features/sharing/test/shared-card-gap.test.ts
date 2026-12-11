/** Mock B: a Shared card stacks its rows 8px apart in every theme, though it borrows the experiment card look. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const brutal = readFileSync(fileURLToPath(new URL("../../../app/styles/brutal.css", import.meta.url)), "utf8");

// The themed `.card.exp-item` gap (12px) loads earlier at the same weight, so the shared rule wins.
test("a themed shared card keeps the 8px row gap", () => {
  assert.match(brutal, /\[data-theme="crt"\]\) \.shared-grid > \.shared-item \{ box-shadow: var\(--sh-card\); gap: var\(--s2\); \}/);
  assert.ok(brutal.indexOf(".shared-grid > .shared-item {") > brutal.indexOf(".card.exp-item {"));
});
