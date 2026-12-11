/** Mock B log: plain head, large entry titles, markdown body like the mock's .log-md, pill kind chips. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/logbook-screen.tsx", import.meta.url)), "utf8");
const checkIns = readFileSync(fileURLToPath(new URL("../ui/past-check-ins.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../app/styles/entity-detail.css", import.meta.url)), "utf8");

test("the head has no entry count and the search reads Search log", () => {
  assert.doesNotMatch(src, /eyebrow=\{logEyebrow/);
  assert.doesNotMatch(src, /function logEyebrow/);
  assert.match(src, /label: "Search log"/);
});

// The mock's 17px title, 20px indent and 6px gap snap to the nearest type and spacing tokens.
test("entry titles are large bold and bodies follow the mock's markdown spacing", () => {
  assert.match(css, /\.card\.log-item \.entity-card-title \{ font-size: var\(--fs-lg\); line-height: 24px; font-weight: 700; \}/);
  assert.match(css, /\.card\.log-item \.log-body \{ font-size: var\(--fs\); line-height: 22px; white-space: normal; \}/);
  assert.match(css, /\.log-body :is\(p, ul, ol\) \{ margin: 8px 0 0; \}/);
  assert.match(css, /\.log-body :is\(ul, ol\) \{ padding-left: var\(--s5\); \}/);
});

test("kind chips are plain pills and the Kinds heading is small", () => {
  assert.match(css, /:is\(\.log-item, \.log-kinds\) \.status \{[^}]*height: 24px;[^}]*border: 0;[^}]*box-shadow: none;/);
  assert.match(css, /\.card\.log-kinds h2 \{ margin: 0 0 var\(--s2\); font-size: var\(--fs-sm\); font-weight: 500; opacity: \.75; \}/);
});

test("check-in dates never wrap", () => {
  assert.match(checkIns, /className="muted log-check-in-date"/);
  assert.match(css, /\.log-check-in-date \{ white-space: nowrap; \}/);
});

// The dates hug the page's left edge like the title, so the timeline adds no empty gutter.
test("the date column is narrow and left-aligned", () => {
  assert.match(css, /\.log-day \{[^}]*grid-template-columns: 64px minmax\(0, 1fr\);/);
  assert.match(css, /\.log-day-mark \{[^}]*align-items: flex-start; text-align: left;/);
});

test("a phone's calendar days are 34px tall, not square", () => {
  assert.match(css, /@media \(max-width: 899px\) \{ \.log-calendar-day \{ aspect-ratio: auto; height: 34px; \} \}/);
});

// Mock B phone: a log entry keeps its time and kind beside the ⋯, top right, like the desk; only other cards drop them under the title.
// The timeline's one column may shrink, so entries never run under the side island.
test("the side panel is its own column; the timeline shrinks instead of overflowing", () => {
  assert.match(css, /\.log-timeline \{[^}]*grid-template-columns: minmax\(0, 1fr\); min-width: 0;/);
  assert.match(css, /\.log-layout \{[^}]*grid-template-columns: minmax\(0, 1fr\) clamp\(240px, 26vw, 300px\);/);
  assert.match(css, /@media \(max-width: 899px\) \{\s*\.log-layout \{ grid-template-columns: minmax\(0, 1fr\); \}\s*\.log-side \{ position: static; order: -1; \}/);
  assert.doesNotMatch(css, /@media \(max-width: 1100px\) \{\s*\.log-layout/);
});

test("a phone log entry keeps its time and kind top right", () => {
  const cards = readFileSync(fileURLToPath(new URL("../../../app/styles/entity-cards.css", import.meta.url)), "utf8");
  const rows = [...cards.matchAll(/^\s*(:not\([^)]*\)) > \.entity-card-head:has\(\.entity-card-status\)/gm)].map((m) => m[1]);
  assert.ok(rows.length >= 6);
  for (const r of rows) assert.equal(r, ":not(.paper-card, .log-item)");
});
