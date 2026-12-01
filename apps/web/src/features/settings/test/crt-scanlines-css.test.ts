import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/brutal.css", import.meta.url)), "utf8");
const hideRule = (query: string) =>
  new RegExp(`@media\\s*${query}\\s*\\{\\s*:root\\[data-theme="crt"\\] body::after\\s*\\{\\s*display:\\s*none;?\\s*\\}\\s*\\}`);

test("CRT scanlines are hidden for users who ask for more contrast", () => {
  assert.match(css, hideRule("\\(prefers-contrast:\\s*more\\)"));
});

test("CRT scanlines are hidden for users who ask for reduced motion", () => {
  assert.match(css, hideRule("\\(prefers-reduced-motion:\\s*reduce\\)"));
});

test("CRT scanlines are off while an ink canvas is mounted, so no DOM sits above it", () => {
  assert.match(css, /:root\[data-theme="crt"\] body:has\(\.ink-canvas\)::after\s*\{\s*display:\s*none;?\s*\}/);
});
