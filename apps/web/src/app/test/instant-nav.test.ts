/**
 * Tab switches show the next screen at once: no crossfade that holds the old page
 * on screen, and no fade-in that starts the new one at opacity 0. Detail
 * forward/back keep a short crossfade.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");

test("a route change does not fade the page in", () => {
  assert.doesNotMatch(read("styles/base.css"), /\.page-transition \{[^}]*animation: page-in/);
});

test("nav-rail tab clicks are plain links, not view transitions", () => {
  assert.doesNotMatch(read("page-transition.tsx"), /navTransition\(\s*"tab"/);
});

test("forward/back crossfades take the fast duration", () => {
  const css = read("styles/motion.css");
  assert.match(css, /::view-transition-old\(vt-page\) \{ animation: vt-fade-out var\(--dur-fast\)/);
  assert.match(css, /::view-transition-new\(vt-page\) \{ animation: vt-fade-in var\(--dur-fast\)/);
});
