/**
 * A swatch's accessible name is a colour a person says, not the token (I20).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { INK_COLOURS } from "@weaveforge/core";

import { inkColourName } from "../ui/ink-colour-name";

test("theme colours read as their role", () => {
  assert.equal(inkColourName("text"), "Text colour");
  assert.equal(inkColourName("warn"), "Theme amber");
  assert.equal(inkColourName("danger"), "Theme red");
});

test("marker colours read as plain names", () => {
  assert.equal(inkColourName("yellow"), "Yellow");
  assert.equal(inkColourName("grey"), "Grey");
});

test("every ink colour has its own name", () => {
  const names = INK_COLOURS.map(inkColourName);
  assert.equal(new Set(names).size, INK_COLOURS.length);
  for (const n of names) assert.ok(n.length > 0);
});
