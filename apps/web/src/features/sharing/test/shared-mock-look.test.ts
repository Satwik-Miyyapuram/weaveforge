/** Mock B Shared with you: one flat card grid with a grid/list switch, Share as the primary action. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const screen = read("../ui/shared-with-me-screen.tsx");
const css = read("../../../app/styles/overlays.css");

test("the head counts items, with a grid/list switch and Share as the primary button", () => {
  assert.match(screen, /"item" : "items"/);
  assert.doesNotMatch(screen, /"person" : "people"/);
  assert.match(screen, /<ViewSwitch\b[^>]*label="Shared layout"/);
  assert.match(screen, /<Button variant="primary" onClick=\{\(\) => setHubOpen\(true\)\}>\s*<ShareIcon \/> Share\s*<\/Button>/);
});

test("cards sit in one grid, not grouped by who shared them; list view is one column", () => {
  assert.doesNotMatch(screen, /byOwner|shared-group/);
  assert.match(screen, /className=\{`exp-list shared-grid\$\{layout === "list" \? " is-list" : ""\}`\}/);
  assert.match(css, /\.shared-grid\.is-list \{[^}]*grid-template-columns: 1fr/);
  assert.doesNotMatch(css, /\.shared-group/);
});

test("a card's head is its type icon and title; its chips sit at the foot's start", () => {
  assert.match(css, /\.shared-card-head \{[^}]*display: flex/);
  assert.match(css, /\.shared-chips \{[^}]*margin-right: auto/);
});
