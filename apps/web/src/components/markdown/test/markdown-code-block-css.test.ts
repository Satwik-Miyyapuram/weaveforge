import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("a highlighted code block takes the theme's background, not Shiki's inline white", () => {
  const css = readFileSync(fileURLToPath(new URL("../../../app/styles/markdown.css", import.meta.url)), "utf8");
  const rule = css.match(/^\.shiki-markdown pre\.shiki \{([^}]*)\}/m)?.[1] ?? "";
  assert.match(rule, /background-color: var\(--neutral\) !important;/);
});
