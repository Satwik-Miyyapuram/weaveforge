/** Mock B: the experiments filter row reads Sort, then Status, then the view switch. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

test("the sort select leads the experiments filter row, before Status", () => {
  const src = readFileSync(fileURLToPath(new URL("../ui/experiments-screen.tsx", import.meta.url)), "utf8");
  const at = (s: string) => src.indexOf(s);
  assert.ok(at("lead={") > 0, "a lead slot");
  assert.ok(at("lead={") < at('aria-label="Sort runs"') && at('aria-label="Sort runs"') < at("facets={["));
});
