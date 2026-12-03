import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("display maths scrolls sideways only: KaTeX's strut a pixel or two past the box shows no vertical scrollbar", () => {
  const css = readFileSync(fileURLToPath(new URL("../../../app/styles/markdown.css", import.meta.url)), "utf8");
  const rule = css.match(/^\.markdown \.math-display \{([^}]*)\}/m)?.[1] ?? "";
  assert.match(rule, /overflow-x: auto;/);
  assert.match(rule, /overflow-y: hidden;/);
});
