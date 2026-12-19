/**
 * The Plan screen is the design board's rail: one ordered list with a dot per
 * milestone and the next one opened up. The old timeline bar, progress card
 * and Show done fold are gone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const screen = readFileSync(fileURLToPath(new URL("../plan-screen.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("../../../../app/styles/entity-detail.css", import.meta.url)), "utf8");

test("milestones sit on one rail, each step with a dot and a state", () => {
  assert.match(screen, /className="exp-list plan-list plan-rail"/);
  assert.match(screen, /className="plan-step" data-state=/);
  assert.match(screen, /className="plan-step-dot"/);
  assert.match(screen, /next=\{m === next\}/);
});

test("no timeline bar, progress card or done fold", () => {
  assert.doesNotMatch(screen, /PlanTimelineBar|FoldButton|progress-card/);
  assert.doesNotMatch(css, /\.plan-(track|mark|today|months|done-toggle)\b/);
});

test("the rail and its dots are styled", () => {
  assert.match(css, /\.plan-step:not\(:last-child\)::after \{/);
  // git.css's `.exp-list { padding: 0 }` loads later; a bare .plan-rail lost to it
  // and the line ran under the cards while the dots hung outside the list.
  assert.match(css, /\.exp-list\.plan-rail \{[^}]*padding: 0 0 0 32px/);
  assert.match(css, /\.plan-step\[data-state="next"\] > \.plan-step-dot \{/);
});
