/**
 * A board (the freeform page) is one square page. Flowing pages lay a note out
 * as A4 sheets with page breaks, so the board must never be flowed: the host
 * hands the note store no line measure on a board, which keeps it paged. One
 * seamless sheet is A4 wide too: a board stroke far right of it never shows.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("the note store flows a note only when it is given a line measure", () => {
  const store = src("../ui/use-ink-note-store.ts");
  assert.match(store, /rowsOfLine && inkFlowingPages\(\)\s*\?\s*await loadFlowingNote/);
});

test("the ink host gives a board no line measure, so a board never flows", () => {
  const host = src("../ui/ink-host.tsx");
  assert.match(host, /rowsOfLine: board \? undefined : rowsOfLine/);
});

test("the ink host never shows a board as one seamless sheet, which is A4 wide and drops its ink", () => {
  const host = src("../ui/ink-host.tsx");
  assert.match(host, /seamless: !board,/);
});
