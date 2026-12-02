import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("a grey rule parts the line numbers from the text", () => {
  const src = readFileSync(fileURLToPath(new URL("../markdown-editor-extensions.ts", import.meta.url)), "utf8");
  assert.match(src, /"\.cm-gutters": \{ borderRight: "1px solid var\(--line\)" \}/);
  // The app theme sets the gutter border too; transparent there hid the rule.
  const theme = readFileSync(fileURLToPath(new URL("../../../lib/theme/codemirror-theme.ts", import.meta.url)), "utf8");
  assert.match(theme, /gutterBorder: "var\(--line\)"/);
});
