/**
 * The IDE's project snapshot reads the project's latest history chunk on open
 * (word count, references, the command palette). The workshop has no history
 * library, so a chunk is an empty project at the version the server sent;
 * throwing there surfaced as an uncaught page error.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Change, Chunk, Snapshot } from "../overleaf-editor-core";

test("a chunk from the server is an empty project at its version", () => {
  const chunk = Chunk.fromRaw({ startVersion: 3, history: {} });
  const snapshot = chunk.getSnapshot();
  assert.ok(snapshot instanceof Snapshot);
  snapshot.applyAll(chunk.getChanges());
  assert.deepEqual(chunk.getChanges(), []);
  assert.deepEqual(snapshot.getFilePathnames(), []);
  assert.equal(chunk.getEndVersion(), 3);
});

test("later changes apply to the empty project without effect", () => {
  const snapshot = new Snapshot();
  snapshot.applyAll([Change.fromRaw({})]);
  assert.deepEqual(snapshot.getFilePathnames(), []);
});
