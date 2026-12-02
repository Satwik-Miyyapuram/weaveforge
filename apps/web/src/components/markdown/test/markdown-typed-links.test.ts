/** When the editor scans for finished `[[links]]` to offer creating: only on an edit or a caret move, with a create handler. */
import assert from "node:assert/strict";
import test from "node:test";
import { shouldScanTypedLinks } from "../markdown-typed-links";

const none = { docChanged: false, selectionSet: false, focusChanged: false };

test("no scan when nothing about the text or caret changed", () => {
  assert.equal(shouldScanTypedLinks(none, true), false);
});

test("a typed change scans, when a create handler exists", () => {
  assert.equal(shouldScanTypedLinks({ ...none, docChanged: true }, true), true);
});

test("a caret move or focus change scans too", () => {
  assert.equal(shouldScanTypedLinks({ ...none, selectionSet: true }, true), true);
  assert.equal(shouldScanTypedLinks({ ...none, focusChanged: true }, true), true);
});

test("no create handler means no scan at all", () => {
  assert.equal(shouldScanTypedLinks({ ...none, docChanged: true }, false), false);
});
