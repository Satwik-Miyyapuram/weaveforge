/**
 * A row of mutually exclusive text choices is the shared SegmentedControl, not a
 * hand-made group with its own button CSS (D02). The sync merge's Mine / Cloud /
 * Both / Edit, its per-change pick, and the shared-with-me type filter were each
 * drawn by hand and looked different from every other toggle row.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

// Mock B moved the shared-with-me type filter into the head's ⋯ menu.
test("the shared-with-me type filter is never a hand-made toggle group", () => {
  const src = read("features/sharing/ui/shared-with-me-screen.tsx");
  assert.doesNotMatch(src, /<ToggleButton\b/);
});

test("no stylesheet draws those groups' buttons by hand", () => {
  for (const f of ["settings.css", "overlays.css", "brutal.css"]) {
    const css = read(`app/styles/${f}`);
    assert.doesNotMatch(css, /\.sync-seg\b/, f);
    assert.doesNotMatch(css, /\.sync-hunk-pick > button/, f);
    assert.doesNotMatch(css, /\.shared-filter\b/, f);
  }
});
