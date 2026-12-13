/**
 * Plan rows follow the design board: each row carries the shared status select
 * on its face (no checkbox, no Status submenu); the next milestone opens up
 * with Mark done and Edit. Chip rows say "Waits for:" and "Compute:"; overdue
 * stands out (design D22, DA-140).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const card = readFileSync(fileURLToPath(new URL("../milestone-card.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../../app/styles/git.css", import.meta.url)), "utf8");

test("each row changes status with the shared select, not a checkbox or submenu", () => {
  assert.match(card, /<StatusSelect/);
  assert.doesNotMatch(card, /wf-check/);
  assert.doesNotMatch(card, /label: "Status",/);
});

test("the next milestone offers Mark done and Edit", () => {
  assert.match(card, /<Button variant="primary" onClick=\{\(\) => void setStatus\("done"\)\}>Mark done<\/Button>/);
  assert.match(card, /className="milestone-next-actions"/);
});

test("chip rows say what they hold", () => {
  assert.match(card, /<span className="plan-chips-label">Waits for:<\/span>/);
  assert.match(card, /<span className="plan-chips-label">Compute:<\/span>/);
  assert.match(css, /\.plan-chips-label \{/);
});

test("overdue stands out from the rest of the due line", () => {
  assert.match(card, /<strong className="milestone-overdue">\{-due\}d overdue<\/strong>/);
  assert.match(css, /\.milestone-overdue \{[^}]*color: var\(--danger\)/);
});
