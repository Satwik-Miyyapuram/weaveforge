/** The Zotero sync result, said in words the user can act on. */
import assert from "node:assert/strict";
import test from "node:test";
import { formatZoteroSyncMessage } from "../ui/zotero-sync-message";

test("a sync with nothing to move says so", () => {
  assert.equal(formatZoteroSyncMessage({ pushed: 0, pulled: 0, deletedLocal: 0 }), "Zotero is up to date.");
});

test("each direction is counted in plain words", () => {
  assert.equal(
    formatZoteroSyncMessage({ pushed: 2, pulled: 3, deletedLocal: 0 }),
    "Zotero sync: 3 added here, 2 sent to Zotero.",
  );
});

test("papers removed locally are counted too", () => {
  assert.equal(
    formatZoteroSyncMessage({ pushed: 0, pulled: 0, deletedLocal: 1 }),
    "Zotero sync: 1 removed here.",
  );
});

test("deletes kept because the paper is still in Zotero elsewhere are counted", () => {
  assert.equal(
    formatZoteroSyncMessage({ pushed: 0, pulled: 0, deletedLocal: 1, deletesSkipped: 2 }),
    "Zotero sync: 1 removed here, 2 kept (still in Zotero outside this sync).",
  );
});
