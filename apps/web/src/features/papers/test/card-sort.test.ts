/**
 * Papers' Sort select (mock B: "Sort: Added" in the filter row). Added and
 * Edited put the newest first, Title runs A to Z, Year puts the newest first
 * with undated papers last; anything unknown falls back to Added.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PAPER_SORTS, sanitizePaperSort, sortPapers } from "../ui/card-sort";

const paper = (id: string, title: string, createdAt: string, updatedAt: string, year?: number) =>
  ({ id, title, createdAt, updatedAt, year, authors: [], status: "to_read", tags: [] }) as never;
const papers = [
  paper("a", "beta", "2026-01-02", "2026-03-01", 2019),
  paper("b", "Alpha", "2026-01-03", "2026-01-03"),
  paper("c", "gamma", "2026-01-01", "2026-04-01", 2021),
];
const ids = (key: string) => sortPapers(papers, sanitizePaperSort(key)).map((p: { id: string }) => p.id);

test("each sort orders the cards", () => {
  assert.deepEqual(ids("added"), ["b", "a", "c"]);
  assert.deepEqual(ids("edited"), ["c", "a", "b"]);
  assert.deepEqual(ids("title"), ["b", "a", "c"]);
  assert.deepEqual(ids("year"), ["c", "a", "b"]);
});

test("an unknown stored sort is Added, and sorting leaves the input alone", () => {
  assert.equal(sanitizePaperSort("nope"), "added");
  assert.equal(sanitizePaperSort(undefined), "added");
  ids("title");
  assert.deepEqual(papers.map((p: { id: string }) => p.id), ["a", "b", "c"]);
  assert.deepEqual(PAPER_SORTS.map((s) => s.label), ["Sort: Added", "Sort: Edited", "Sort: Title", "Sort: Year"]);
});

test("the papers filter row has the Sort select", () => {
  const src = readFileSync(fileURLToPath(new URL("../ui/papers-list.tsx", import.meta.url)), "utf8");
  assert.match(src, /aria-label="Sort papers"/);
  assert.match(src, /sortPapers\(/);
});
