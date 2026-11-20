/** What a `[[` query means: the note part, and whether it is still being typed. */
import assert from "node:assert/strict";
import test from "node:test";
import { parseWikilinkQuery } from "../markdown-wikilink-query";

test("a plain query is the note name and can be completed", () => {
  assert.deepEqual(parseWikilinkQuery("Reading list"), { note: "Reading list", completable: true });
  assert.deepEqual(parseWikilinkQuery("  Trim me "), { note: "Trim me", completable: true });
});

test("past a heading marker the note part is fixed, so no note list is offered", () => {
  assert.deepEqual(parseWikilinkQuery("Thesis#Method"), { note: "Thesis", completable: false });
});

test("past an alias bar the note part is fixed, so no note list is offered", () => {
  assert.deepEqual(parseWikilinkQuery("Thesis|the draft"), { note: "Thesis", completable: false });
});

test("an empty query is completable with an empty note name", () => {
  assert.deepEqual(parseWikilinkQuery(""), { note: "", completable: true });
});
