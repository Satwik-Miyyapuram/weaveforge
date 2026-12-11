/** Mock B AI suggestions: one card of rows, each a kind, a title, Before/After boxes, Accept and Dismiss. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/ai-proposal-review-screen.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../app/styles/ai-review.css", import.meta.url)), "utf8");

test("the head says Newest first with a waiting chip, and the bulk actions live in the ⋯ menu", () => {
  // The line sits inside the header, as in the mock, not under it.
  assert.match(src, /<ScreenHead title="AI suggestions" note=\{visible\.length > 0 && <p className="ai-review-sub">/);
  assert.match(css, /\.ai-review-sub \{[^}]*margin: 0;/);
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
  assert.match(src, /className="ai-review-box is-after" data-state="done"/);
  assert.match(src, /className="ai-review-box is-before" data-state="problem"/);
  assert.match(css, /\.ai-review-box \{[^}]*gap: 8px;[^}]*background: color-mix\(in srgb, var\(--state-fg\) 14%, var\(--surface\)\);[^}]*border: 1px solid color-mix\(in srgb, var\(--state-fg\) 35%, var\(--surface\)\)/);
  assert.match(css, /:root\[data-theme="crt"\] \.ai-review-box \{ background: var\(--state-bg\); border-color: var\(--state-fg\); \}/);
  assert.match(css, /\.ai-review-box\.is-before > :last-child \{ text-decoration: line-through; text-decoration-color: var\(--muted\); \}/);
  assert.match(css, /\.ai-review-boxlabel \{[^}]*color: var\(--text\)/);
  assert.match(css, /:root:root \.ai-review-box \.ai-proposal-content \{ background: none; border: 0; border-radius: 0; padding: 0; \}/);
  assert.match(css, /\.ai-review-row \{[^}]*grid-template-columns: minmax\(180px, 1fr\) minmax\(0, 2fr\) auto/);
});

test("Accept is the primary button and Dismiss the quiet one", () => {
  assert.match(src, /<Button variant="ghost" disabled=\{busy !== null\} onClick=\{\(\) => void run\(item\.id, "reject"\)\}>Dismiss<\/Button>/);
  assert.match(src, /if \(item\.kind === "append_paper_note"\) return "Accept and append";/);
  assert.match(src, /return "Accept";/);
});

test("titles and Before/After rows are the mock's compact 14/20 text", () => {
  assert.match(css, /\.ai-review-title \{[^}]*font-size: var\(--fs\); line-height: 20px; font-weight: 600;[^}]*overflow-wrap: break-word;/);
  assert.match(css, /\.ai-review-change \{[^}]*gap: 4px;/);
  assert.match(css, /\.ai-review-box \{[^}]*font-size: var\(--fs\); line-height: 20px;/);
  assert.match(css, /\.ai-review-boxlabel \{[^}]*line-height: 20px;/);
  // The After markdown is one plain line: no paragraph margins or larger type.
  assert.match(css, /:root:root \.ai-review-box :is\(\.ai-proposal-content, \.ai-proposal-content :is\(p, ul, ol\)\) \{ margin: 0; font: inherit; \}/);
});

// Mock B rows carry only the kind and title; Accept and Dismiss sit at the right on a phone too.
test("rows have no date line and narrow screens keep the actions at the right", () => {
  assert.doesNotMatch(src, /ai-review-meta/);
  assert.doesNotMatch(css, /ai-review-meta/);
  assert.match(css, /@media \(max-width: 900px\) \{[^}]*\}\s*\.ai-review-actions \{ justify-content: flex-end; \}/);
});
