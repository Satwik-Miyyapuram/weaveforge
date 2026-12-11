/** Overleaf projects are masonry tiles, preview on top; pinned ones are tinted blue (mock B). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../markdown.css", import.meta.url)), "utf8");

// Mock B deals the tiles round-robin into columns, so a title-only tile sits short under its neighbour.
test("the cards are dealt into masonry columns, narrower on a phone", () => {
  const tsx = readFileSync(fileURLToPath(new URL("../../../features/report/ui/overleaf-workspace.tsx", import.meta.url)), "utf8");
  assert.match(tsx, /<CardColumns\s+className="overleaf-cards"[\s\S]{0,200}?minColumnWidth=\{narrow \? 150 : 210\}/);
  assert.doesNotMatch(css, /ul\.overleaf-cards/);
});

test("a tile is one column: preview first, then the title; no 48px side thumbnail", () => {
  assert.doesNotMatch(css, /grid-template-columns: 48px/);
  // Mock B: the preview is the top of the page cropped to 210:150, title 8px below.
  assert.match(css, /\.overleaf-card \{ align-content: start; gap: var\(--s2\); \}/);
  assert.match(css, /\.overleaf-card__page \{[^}]*order: -1;[^}]*aspect-ratio: 210 \/ 150;/);
  assert.match(css, /\.overleaf-card__empty \{[^}]*height: 100%;/);
  assert.doesNotMatch(css, /\.overleaf-card__empty \{ height: 90px; \}/);
  assert.match(css, /\.overleaf-card__page img \{[^}]*height: 100%;[^}]*object-position: top;/);
  // No PDF: the zero-height page also gives back the card's gap, so the tile is title-only.
  assert.match(css, /\.overleaf-card__page\.is-none \{ height: 0; border: 0; margin-bottom: calc\(-1 \* var\(--s2\)\); \}/);
});

// Themed cards (brutal, CRT) paint from --card-tint and --bw-line, so the tint goes through those.
test("a pinned tile is tinted with the accent, in every theme", () => {
  assert.match(css, /\.overleaf-card\.is-pinned \{ --card-tint: color-mix\(in srgb, var\(--accent\) 16%, var\(--surface\)\); --bw-line: var\(--accent\); --card-edge: var\(--accent\); background: var\(--card-tint\); border-color: var\(--accent\); \}/);
});

test("an open project hides the list header, wherever the header sits", () => {
  assert.match(css, /\.report-overleaf-screen:has\(\.overleaf-detail\) \.screen-head \{ display: none; \}/);
});

// Mock B: no Pinned heading or legend; the phone filter row stays off a wide screen, whose head has the search.
test("no Pinned heading or legend, and the filter row is for phones only", () => {
  assert.doesNotMatch(css, /overleaf-pinned|overleaf-legend|overleaf-swatch/);
  const tsx = readFileSync(fileURLToPath(new URL("../../../features/report/ui/overleaf-workspace.tsx", import.meta.url)), "utf8");
  assert.doesNotMatch(tsx, /<h2>Pinned<\/h2>/);
  assert.match(css, /@media \(min-width: 600px\) \{ \.overleaf-workspace > \.filter-row \{ display: none; \} \}/);
});

test("a pinned tile keeps its accent edge when surfaces are borderless (mock B)", () => {
  // surfaces.css clears card borders at (0,3,0); `:root:root` lifts this to (0,4,0).
  assert.match(css, /:root:root \.overleaf-card\.is-pinned \{ border-color: var\(--accent\); \}/);
});

// Mock B: tiles start 24px under the head on a desk and 20px under the filter row on a phone.
// The head sits inside the workspace grid (16px gap), so the head and row margins give that gap back.
test("the tiles sit 24px under the head, 20px under the phone filter row", () => {
  assert.match(css, /\.overleaf-cards\.card-columns \{ margin: 0; \}/);
  assert.match(css, /@media \(min-width: 600px\) \{ :root:root \.overleaf-workspace > \.screen-head \{ margin-bottom: var\(--s2\) !important; \} \}/);
  assert.match(css, /:root:root \.overleaf-workspace > \.filter-row \{ margin-bottom: var\(--s1\) !important; \}/);
});
