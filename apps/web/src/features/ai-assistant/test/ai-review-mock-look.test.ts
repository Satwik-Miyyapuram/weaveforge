/** Mock B AI suggestions: one card of rows, each a kind, a title, Before/After boxes, Accept and Dismiss. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/ai-proposal-review-screen.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../app/styles/ai-review.css", import.meta.url)), "utf8");

test("the head says Newest first with a waiting chip, and the bulk actions live in the ⋯ menu", () => {
  assert.match(src, /<p className="ai-review-sub">/);
  assert.match(src, /<span className="state-chip" data-state="attention">\{visible\.length\} waiting<\/span>/);
  assert.doesNotMatch(src, /ai-review-toolbar/);
  assert.doesNotMatch(src, /<Chip /);
  assert.match(src, /label: "Accept all"/);
  assert.match(src, /label: "Dismiss all"/);
  assert.match(src, /label: "Group by kind"/);
});

test("suggestions are rows of one card, newest first", () => {
  assert.match(src, /<ul className="card ai-review-rows">/);
  assert.match(src, /<li key=\{item\.id\} className="ai-review-row">/);
  assert.match(src, /b\.createdAt\.localeCompare\(a\.createdAt\)/);
  assert.doesNotMatch(src, /<EntityCard/);
});

test("each row shows the kind over the title, then After (and Before when there was nothing)", () => {
  assert.match(src, /<span className="ai-review-kind">\{label\[item\.kind\]\}<\/span>/);
  assert.match(src, /<strong className="ai-review-title">\{title\}<\/strong>/);
  assert.match(src, /className="ai-review-box is-after"/);
  assert.match(src, /className="ai-review-box is-before"/);
  assert.match(css, /\.ai-review-box\.is-before \{[^}]*background: var\(--tint-danger\)/);
  assert.match(css, /\.ai-review-box\.is-after \{[^}]*background: var\(--tint-read\)/);
  assert.match(css, /\.ai-review-row \{[^}]*grid-template-columns: minmax\(180px, 1fr\) minmax\(0, 2fr\) auto/);
});

test("Accept is the primary button and Dismiss the quiet one", () => {
  assert.match(src, /<Button variant="ghost" disabled=\{busy !== null\} onClick=\{\(\) => void run\(item\.id, "reject"\)\}>Dismiss<\/Button>/);
  assert.match(src, /if \(item\.kind === "append_paper_note"\) return "Accept and append";/);
  assert.match(src, /return "Accept";/);
});
