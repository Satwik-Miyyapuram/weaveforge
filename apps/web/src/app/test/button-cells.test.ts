/**
 * classifyButton maps a button's classes to one cell of the button system
 * (.agents/ui-buttons.md), or null when the classes are off the system.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyButton } from "../../../e2e/helpers/button-cells.mjs";

const cell = (classes: string) => classifyButton(classes.split(" "));

test("every look, tone, size and shape of .wf-btn is a cell", () => {
  assert.deepEqual(cell("wf-btn"), { kind: "btn", look: "default", tone: "normal", size: "default", shape: "text" });
  assert.deepEqual(cell("wf-btn wf-primary wf-danger"), { kind: "btn", look: "primary", tone: "danger", size: "default", shape: "text" });
  assert.deepEqual(cell("wf-btn wf-ghost wf-danger wf-sm"), { kind: "btn", look: "ghost", tone: "danger", size: "sm", shape: "text" });
  assert.deepEqual(cell("wf-btn wf-danger"), { kind: "btn", look: "default", tone: "danger", size: "default", shape: "text" });
});

test("an icon button is ghost unless it says primary", () => {
  assert.deepEqual(cell("wf-btn wf-icon"), { kind: "btn", look: "ghost", tone: "normal", size: "default", shape: "icon" });
  assert.deepEqual(cell("wf-btn wf-icon wf-danger wf-sm"), { kind: "btn", look: "ghost", tone: "danger", size: "sm", shape: "icon" });
  assert.deepEqual(cell("wf-btn wf-icon wf-primary"), { kind: "btn", look: "primary", tone: "normal", size: "default", shape: "icon" });
});

test("a button is one size: sm, default or lg, never two", () => {
  assert.deepEqual(cell("wf-btn wf-primary wf-lg"), { kind: "btn", look: "primary", tone: "normal", size: "lg", shape: "text" });
  assert.equal(cell("wf-btn wf-sm wf-lg"), null);
  assert.equal(cell("wf-tool wf-lg"), null);
});

test("a toolbar tool has one size and no look", () => {
  assert.deepEqual(cell("wf-tool"), { kind: "tool", look: null, tone: "normal", size: "default", shape: "icon" });
  assert.equal(cell("wf-tool wf-sm"), null);
  assert.equal(cell("wf-tool wf-primary"), null);
  assert.equal(cell("wf-tool wf-danger"), null);
});

test("off the system: two looks, a retired class, an unknown wf-* class or no kind", () => {
  assert.equal(cell("wf-btn wf-primary wf-ghost"), null);
  assert.equal(cell("wf-btn wf-danger-ghost"), null);
  assert.equal(cell("wf-btn wf-xl"), null);
  assert.equal(cell("wf-btn wf-btn-special"), null);
  assert.equal(cell("wf-btn wf-tool"), null);
  assert.equal(cell("wf-primary"), null);
  assert.equal(cell("my-button"), null);
});

test("non-wf classes and repeats do not change the cell", () => {
  assert.deepEqual(cell("wf-btn  wf-sm wf-sm is-busy"), cell("wf-btn wf-sm"));
});
