import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/brutal.css", import.meta.url)), "utf8");
const OVERLAY = ':root[data-theme="crt"]:not([data-scanlines="off"]) .crt-glass,';
/** The first rule inside the first `@media` block whose query list names `query`. */
const firstRuleUnder = (query: string) => {
  const block = css.split("@media ").find((b) => b.slice(0, b.indexOf("{")).includes(query)) ?? "";
  return block.slice(block.indexOf("{") + 1, block.indexOf("}"));
};

test("CRT scanlines are hidden for users who ask for more contrast", () => {
  const rule = firstRuleUnder("(prefers-contrast: more)");
  assert.ok(rule.includes(OVERLAY));
  assert.match(rule, /display:\s*none/);
});

test("CRT scanlines are hidden for users who ask for reduced motion", () => {
  const rule = firstRuleUnder("(prefers-reduced-motion: reduce)");
  assert.ok(rule.includes(OVERLAY));
  assert.match(rule, /display:\s*none/);
});

test("CRT scanlines are off while an ink canvas is mounted, so no DOM sits above it", () => {
  assert.match(css, /:root\[data-theme="crt"\] body:has\(\.ink-canvas\) \.crt-glass\s*\{\s*display:\s*none;?\s*\}/);
});
