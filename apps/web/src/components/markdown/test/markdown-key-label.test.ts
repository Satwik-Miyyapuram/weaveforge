/** Menu shortcut labels: Ctrl/Alt/Shift read as the symbols a Mac user expects. */
import assert from "node:assert/strict";
import test from "node:test";
import { keyLabel } from "../markdown-key-label";

test("on Windows and Linux the shortcut is printed as written", () => {
  assert.equal(keyLabel("Ctrl+Shift+V", false), "Ctrl+Shift+V");
  assert.equal(keyLabel("Ctrl+Alt+Shift+V", false), "Ctrl+Alt+Shift+V");
});

test("on Mac Ctrl becomes Cmd, Alt becomes Option, Shift becomes the arrow", () => {
  assert.equal(keyLabel("Ctrl+Shift+V", true), "⌘⇧V");
  assert.equal(keyLabel("Ctrl+Alt+Shift+V", true), "⌘⌥⇧V");
  assert.equal(keyLabel("Ctrl+B", true), "⌘B");
});

test("a key with no modifier is unchanged on both platforms", () => {
  assert.equal(keyLabel("Tab", true), "Tab");
  assert.equal(keyLabel("Tab", false), "Tab");
});
