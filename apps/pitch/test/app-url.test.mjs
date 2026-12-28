import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { appHref } from "../scripts/lib/app-url.mjs";

test("appHref inserts a separating slash when APP_URL omits a trailing slash", () => {
  assert.equal(appHref("https://app.weaveforge.org", "papers"), "https://app.weaveforge.org/papers");
  assert.equal(appHref("https://app.weaveforge.org/", "papers"), "https://app.weaveforge.org/papers");
  assert.equal(appHref("https://app.weaveforge.org", "/papers"), "https://app.weaveforge.org/papers");
});

test("appHref preserves relative base paths", () => {
  assert.equal(appHref("/", "papers"), "/papers");
  assert.equal(appHref("/app", "papers"), "/app/papers");
  assert.equal(appHref("/app/", "/papers"), "/app/papers");
});

test("not-found.tsx builds the papers link through appHref instead of raw string concatenation", () => {
  const source = readFileSync(fileURLToPath(new URL("../app/not-found.tsx", import.meta.url)), "utf8");
  assert.doesNotMatch(source, /\$\{APP_URL\}papers/);
  assert.match(source, /appHref\(APP_URL,\s*["']papers["']\)/);
});
