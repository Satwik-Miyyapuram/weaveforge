/**
 * Open note IDs held in the workspace may contain spaces in their paths;
 * serializing them as a space-delimited string splits a single path into
 * multiple bogus IDs and breaks `holdOpenNotes`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { holdOpenNotes, isNoteOpen } from "@/features/workspace/application/parts-3";
import { decodeOpenNoteIds, encodeOpenNoteIds } from "../ui/workspace-screen-support";

test("open note IDs with spaces round-trip and stay intact in holdOpenNotes", () => {
  const ids = ["notes/My Research Note.md", "notes/Sub Folder/Draft 2.ink.md", "plain-id"];
  const key = encodeOpenNoteIds(ids);
  const decoded = decodeOpenNoteIds(key);
  assert.deepEqual(decoded, ids);

  const release = holdOpenNotes(decoded);
  try {
    for (const id of ids) {
      assert.equal(isNoteOpen(id), true, `expected ${id} to be held open`);
    }
    assert.equal(isNoteOpen("notes/My"), false, "space-split prefix must not be marked open");
  } finally {
    release();
  }
  for (const id of ids) {
    assert.equal(isNoteOpen(id), false, `expected ${id} to be released`);
  }
});
