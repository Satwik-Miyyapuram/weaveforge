/** Mock B Overleaf tiles: short rows, a small title, and a pin drawn in the app's ink, not an emoji. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const css = read("../../../app/styles/markdown.css");
const card = read("../ui/overleaf-project-card.tsx");

test("a row of tiles without previews stays short: tiles do not stretch to the tallest", () => {
  assert.match(css, /\.overleaf-project-list ul\.overleaf-cards \{[^}]*align-items: start/);
});

test("a tile's title is small, like the mock", () => {
  assert.match(css, /\.overleaf-card \.entity-card-title \{[^}]*font-size: var\(--fs-sm\)/);
});

test("the pin is a stroke icon in currentColor, filled with the accent when pinned", () => {
  assert.doesNotMatch(card, /📌/);
  assert.match(card, /<PinIcon/);
  assert.match(css, /\.overleaf-pin\.is-pinned \{[^}]*color: var\(--accent\)[^}]*fill: currentColor/);
  assert.doesNotMatch(css, /filter: grayscale/);
});
