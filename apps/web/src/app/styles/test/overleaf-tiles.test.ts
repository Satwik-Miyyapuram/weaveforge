/** Overleaf projects are a grid of tiles, preview on top; pinned ones are tinted blue (mock B). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../markdown.css", import.meta.url)), "utf8");

test("the cards fill a grid of tiles, narrower on a phone", () => {
  assert.match(css, /\.overleaf-project-list ul\.overleaf-cards \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(210px, 1fr\)\);/);
  const phone = css.slice(css.indexOf("@media (max-width: 599px)"));
  assert.match(phone, /ul\.overleaf-cards \{[^}]*minmax\(150px, 1fr\)/);
});

test("a tile is one column: preview first, then the title; no 48px side thumbnail", () => {
  assert.doesNotMatch(css, /grid-template-columns: 48px/);
  assert.match(css, /\.overleaf-card__page \{[^}]*order: -1;[^}]*height: 120px;/);
  assert.match(css, /\.overleaf-card__page\.is-none \{[^}]*height: 0;/);
});

test("a pinned tile is tinted with the accent, and the legend shows the swatch", () => {
  assert.match(css, /\.overleaf-card\.is-pinned \{[^}]*background: color-mix\(in srgb, var\(--accent\) 16%, var\(--surface\)\);[^}]*border-color: var\(--accent\);/);
  assert.match(css, /\.overleaf-swatch \{[^}]*background: color-mix\(in srgb, var\(--accent\) 16%, var\(--surface\)\);/);
});

test("an open project hides the list header, wherever the header sits", () => {
  assert.match(css, /\.report-overleaf-screen:has\(\.overleaf-detail\) \.screen-head \{ display: none; \}/);
});

test("the Pinned heading is a small muted label over the tiles, not a card title", () => {
  assert.match(css, /\.overleaf-pinned > h2 \{[^}]*font-size: var\(--fs-xs\);[^}]*font-weight: 600;[^}]*color: var\(--muted\);/);
  const tsx = readFileSync(fileURLToPath(new URL("../../../features/report/ui/overleaf-workspace.tsx", import.meta.url)), "utf8");
  assert.match(tsx, /<h2>Pinned<\/h2>/);
});

test("a pinned tile keeps its accent edge when surfaces are borderless (mock B)", () => {
  // surfaces.css clears card borders at (0,3,0); `:root:root` lifts this to (0,4,0).
  assert.match(css, /:root:root \.overleaf-card\.is-pinned \{ border-color: var\(--accent\); \}/);
});
