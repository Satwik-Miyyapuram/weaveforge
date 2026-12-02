import assert from "node:assert/strict";
import { test } from "node:test";

import { showsScanlinesRow } from "../application/scanlines-row";

test("the scanlines row shows when the CRT theme is either the light or the dark theme", () => {
  assert.equal(showsScanlinesRow("crt", "dark-default"), true);
  assert.equal(showsScanlinesRow("light-default", "crt"), true);
  assert.equal(showsScanlinesRow("crt", "crt"), true);
});

test("the scanlines row stays hidden when no CRT theme is chosen", () => {
  assert.equal(showsScanlinesRow("light-default", "dark-default"), false);
});
