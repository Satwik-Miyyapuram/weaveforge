import { test } from "node:test";
import assert from "node:assert/strict";

import { rowMenuIds } from "../application/explorer-row-menu";

test("a document row offers open, rename, new note here, copy link and copy path, in that order", () => {
  assert.deepEqual(
    rowMenuIds({ document: true, renamable: true, canCreateNote: true }),
    ["open", "rename", "new-note-here", "copy-link", "copy-path"],
  );
});

test("a folder row offers rename, new note here and copy path, but no open or copy link", () => {
  assert.deepEqual(
    rowMenuIds({ document: false, renamable: true, canCreateNote: true }),
    ["rename", "new-note-here", "copy-path"],
  );
});

test("N5: a note row offers split, duplicate, move to top and delete, delete last", () => {
  assert.deepEqual(
    rowMenuIds({
      document: true,
      renamable: true,
      canCreateNote: true,
      splittable: true,
      duplicable: true,
      nested: true,
      deletable: true,
    }),
    ["open", "open-split", "rename", "new-note-here", "duplicate", "move-to-top", "copy-link", "copy-path", "delete"],
  );
});

test("N5: each extra item shows only when its fact holds", () => {
  const base = { document: true, renamable: false, canCreateNote: false };
  assert.deepEqual(rowMenuIds({ ...base, deletable: true }), ["open", "copy-link", "copy-path", "delete"]);
  assert.deepEqual(rowMenuIds({ ...base, nested: true }), ["open", "move-to-top", "copy-link", "copy-path"]);
  assert.deepEqual(rowMenuIds({ ...base, splittable: false, duplicable: false }), ["open", "copy-link", "copy-path"]);
});

test("N5: a folder row never offers split or duplicate, even if asked", () => {
  assert.deepEqual(
    rowMenuIds({ document: false, renamable: false, canCreateNote: false, splittable: true, duplicable: true }),
    ["copy-path"],
  );
});

test("a row that cannot be renamed or hold a note drops those items", () => {
  assert.deepEqual(
    rowMenuIds({ document: true, renamable: false, canCreateNote: false }),
    ["open", "copy-link", "copy-path"],
  );
  assert.deepEqual(
    rowMenuIds({ document: false, renamable: false, canCreateNote: false }),
    ["copy-path"],
  );
});
