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
