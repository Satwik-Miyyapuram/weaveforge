/**
 * Notes' filter row (mock B: "Sort: Edited", Type, Folder, Tag). Edited and
 * Added put the newest first, Title runs A to Z; Type and Folder keep only the
 * picked kinds and the notes directly in the picked folders.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { NOTE_SORTS, folderOptions, noteType, pickNoteFacets, sanitizeNoteSort, sortNotes } from "../ui/note-facets";

const note = (id: string, title: string, createdAt: string, updatedAt: string, more: object = {}) =>
  ({ id, title, createdAt, updatedAt, sortOrder: 0, ...more }) as never;
const notes = [
  note("f", "Drafts", "2026-01-01", "2026-01-01", { folder: true }),
  note("a", "beta", "2026-01-02", "2026-03-01", { parentId: "f" }),
  note("b", "Alpha", "2026-01-03", "2026-01-03", { kind: "canvas" }),
];
const ids = (list: readonly { id: string }[]) => list.map((n) => n.id);

test("each sort orders the notes and leaves the input alone", () => {
  assert.deepEqual(ids(sortNotes(notes, sanitizeNoteSort("edited"))), ["a", "b", "f"]);
  assert.deepEqual(ids(sortNotes(notes, sanitizeNoteSort("added"))), ["b", "a", "f"]);
  assert.deepEqual(ids(sortNotes(notes, sanitizeNoteSort("title"))), ["b", "a", "f"]);
  assert.deepEqual(ids(notes), ["f", "a", "b"]);
  assert.equal(sanitizeNoteSort("nope"), "edited");
  assert.deepEqual(NOTE_SORTS.map((s) => s.label), ["Sort: Edited", "Sort: Added", "Sort: Title"]);
});

test("Type and Folder keep what is picked; nothing picked keeps all", () => {
  assert.deepEqual(ids(pickNoteFacets(notes, { types: [], folders: [] })), ["f", "a", "b"]);
  assert.deepEqual(ids(pickNoteFacets(notes, { types: ["canvas"], folders: [] })), ["b"]);
  assert.deepEqual(ids(pickNoteFacets(notes, { types: [], folders: ["f"] })), ["a"]);
  assert.deepEqual(notes.map(noteType), ["folder", "note", "canvas"]);
  assert.deepEqual(folderOptions(notes), [{ value: "f", label: "Drafts" }]);
});

test("the notes filter row reads Sort, Type, Folder, Tag, in the mock's order", () => {
  const src = readFileSync(fileURLToPath(new URL("../ui/vault-screen/vault-screen.tsx", import.meta.url)), "utf8");
  const at = (s: string) => src.indexOf(s);
  // The sort select leads the row, before any facet.
  assert.ok(at("lead={") > 0 && at("lead={") < at('aria-label="Sort notes"') && at('aria-label="Sort notes"') < at("facets={["));
  assert.ok(at('label: "Type"') > 0 && at('label: "Type"') < at('label: "Folder"') && at('label: "Folder"') < at('label: "Tag"'));
  assert.doesNotMatch(src, /label: "Tags"/);
  // Lists is not in the mock: it shows only while a list filter is on, so it can be cleared.
  assert.match(src, /\.\.\.\(listFilter\.length > 0\s*\?\s*\[/);
});
