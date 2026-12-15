/** Mock B Overleaf tiles: a body-size title and a pin drawn in the app's ink, not an emoji. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const css = read("../../../app/styles/markdown.css");
const card = read("../ui/overleaf-project-card.tsx");

test("a tile's title is body size at medium weight, like the mock", () => {
  assert.match(css, /\.overleaf-card \.entity-card-title \{ font-size: var\(--fs\); font-weight: 500; \}/);
});

// Mock B's pin is red when set and faint when not; drawn as the app's icon so it looks the same on every OS.
test("the pin is a stroke icon, filled red when pinned and faint when not", () => {
  assert.doesNotMatch(card, /📌/);
  assert.match(card, /<PinIcon/);
  assert.match(css, /\.overleaf-pin \{ opacity: 0\.35; \}/);
  assert.match(css, /\.overleaf-pin\.is-pinned \{ opacity: 1; color: var\(--danger\); fill: currentColor; \}/);
  assert.doesNotMatch(css, /filter: grayscale/);
});
