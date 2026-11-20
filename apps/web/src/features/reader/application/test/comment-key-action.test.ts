import { test } from "node:test";
import assert from "node:assert/strict";

import { commentKeyAction } from "../comment-key-action";

test("Enter submits the comment", () => {
  assert.equal(commentKeyAction({ key: "Enter", shiftKey: false }), "submit");
});

test("Shift+Enter adds a newline and does not submit", () => {
  assert.equal(commentKeyAction({ key: "Enter", shiftKey: true }), "newline");
});

test("other keys are left to the textarea", () => {
  assert.equal(commentKeyAction({ key: "a", shiftKey: false }), "ignore");
});

test("Enter while an IME is composing is not a submit", () => {
  assert.equal(commentKeyAction({ key: "Enter", shiftKey: false, composing: true }), "ignore");
});
