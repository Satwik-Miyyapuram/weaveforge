import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

// An override only takes effect when next.config.mjs lists it in the swap pattern.
test("next.config.mjs swaps in every file under overrides/", () => {
  const config = readFileSync(new URL("../../../../../next.config.mjs", import.meta.url), "utf8");
  const literal = /const overridden =\s*\/(.+)\/;\n/.exec(config)?.[1];
  assert.ok(literal, "no `overridden` pattern in next.config.mjs");
  const overridden = new RegExp(literal);
  const root = fileURLToPath(new URL("../overrides/", import.meta.url));
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => `${e.parentPath}/${e.name}`.slice(root.length).replace(/\\/g, "/"));
  assert.ok(files.length > 0);
  for (const file of files) assert.match(`/services/web/${file}`, overridden, `${file} is never swapped in`);
});
