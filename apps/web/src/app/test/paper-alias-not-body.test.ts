/** Overleaf's IDE sets `body[data-theme="light"]`; the Paper alias must not repaint the app from it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("the Paper alias skips body", () => {
  const css = read("../themes/light.css");
  assert.match(css, /\[data-theme="light"\]:not\(body\)\s*\{/);
  assert.doesNotMatch(css, /\[data-theme="light"\]\s*\{/);
});
