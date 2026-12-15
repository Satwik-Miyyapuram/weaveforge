import { test } from "node:test";
import assert from "node:assert/strict";
import { papersCountLine } from "../ui/papers-count-line";

const p = (status: string) => ({ status });

test("papersCountLine: papers, read and skimmed, as mock B shows", () => {
  assert.equal(papersCountLine([p("read"), p("read"), p("skimmed"), p("to_read")]), "4 papers · 2 read · 1 skimmed");
});

test("papersCountLine: one paper is singular", () => {
  assert.equal(papersCountLine([p("read")]), "1 paper · 1 read · 0 skimmed");
});

test("papersCountLine: no papers, no line", () => {
  assert.equal(papersCountLine([]), undefined);
});
