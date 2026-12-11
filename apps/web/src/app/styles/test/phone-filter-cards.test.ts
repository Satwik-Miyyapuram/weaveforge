/**
 * Mock B on a phone: the filter row is search plus a funnel "Filters" button
 * (no layout switch), and a card's status drops to its own row under the title.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (f: string) => readFileSync(path.join(src, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const papers = read("app/styles/papers.css");
const cards = read("app/styles/entity-cards.css");
const filterRow = read("components/filter-row.tsx");

const phone = (css: string) => [...css.matchAll(/@media \(max-width: 899px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");

test("the phone hide outranks rules.css's `:root:root .view-switch--icons` display", () => {
  assert.match(phone(papers), /:root:root \.filter-row:has\(> \.filter-phone\) > :not\(\.filter-phone\) \{ display: none; \}/);
});

test("the phone Filters button carries the funnel icon", () => {
  assert.match(filterRow, /import \{ FilterIcon \} from "\.\/view-icons";/);
  assert.match(filterRow, /<FilterIcon \/>\s*\{chips\.length > 0/);
});

test("a phone card puts its status on its own row under the title; ⋯ stays top-right", () => {
  const p = phone(cards).replaceAll(":not(.paper-card, .log-item) > ", "");
  assert.match(phone(cards), /:not\(\.paper-card, \.log-item\) > \.entity-card-head:has\(\.entity-card-status\) \{[^}]*display: grid;/);
  assert.match(p, /\.entity-card-head:has\(\.entity-card-status\) \{[^}]*display: grid;/);
  assert.match(p, /\.entity-card-head:has\(\.entity-card-status\) > \.entity-card-controls \{ display: contents; \}/);
  assert.match(p, /\.entity-card-head:has\(\.entity-card-status\) \.entity-card-status \{[^}]*grid-row: 2;/);
  assert.match(p, /\.entity-card-head:has\(\.entity-card-status\) \.entity-card-controls--menu > :last-child \{[^}]*grid-row: 1;/);
});

test("a phone paper card keeps the mock's status and ⋮ beside the title", () => {
  assert.doesNotMatch(phone(cards), /^\s*\.entity-card-head:has\(\.entity-card-status\)/m);
});
