/** The papers table's sort, read back from storage: a bad stored value falls back to the default. */
import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeTableSort, DEFAULT_TABLE_SORT } from "../ui/table-sort";

test("the default sort is title, A to Z", () => {
  assert.deepEqual(DEFAULT_TABLE_SORT, { key: "title", dir: "asc" });
});

test("a stored valid sort is kept", () => {
  assert.deepEqual(sanitizeTableSort({ key: "year", dir: "desc" }), { key: "year", dir: "desc" });
  assert.deepEqual(sanitizeTableSort({ key: "status", dir: "asc" }), { key: "status", dir: "asc" });
});

test("anything malformed falls back to the default", () => {
  for (const raw of [null, undefined, "year", 3, [], {}, { key: "abstract", dir: "asc" }, { key: "year", dir: "up" }, { key: "year" }]) {
    assert.deepEqual(sanitizeTableSort(raw), DEFAULT_TABLE_SORT, JSON.stringify(raw));
  }
});
