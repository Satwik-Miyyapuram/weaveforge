import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "../../src/index.js";

/**
 * The project's JSON data files, which are two-way like the markdown.
 *
 * Boundary smoke checks over the Rust wrappers, keeping the data-safety rules
 * visible here: a file that cannot be read says nothing rather than "empty",
 * and a row is only removed when the folder side moved it. The full origin
 * matrix lives in the wf-core workspace tests.
 */
const PROJECT = { id: "8d731734-bdcd-4f08-b648-efd15fdf75da", name: "MSc Thesis" };
const ROOT = rust().projectDir(PROJECT);

test("the data files are the reader's, the machinery is not", () => {
  assert.equal(rust().isAppOwnedPath(`${ROOT}/.weaveforge/relations.json`), false);
  assert.equal(rust().isAppOwnedPath(`${ROOT}/.weaveforge/mirror.json`), true);
  assert.equal(rust().isAppOwnedPath(`.git/index`), true);
  assert.equal(rust().jsonKindOfPath(`${ROOT}/.weaveforge/reading-list-items.json`), "reading_list_items");
  assert.equal(rust().jsonKindOfPath(`${ROOT}/.weaveforge/mirror.json`), null);
  assert.equal(rust().jsonDataPath(ROOT, "relations"), `${ROOT}/.weaveforge/relations.json`);
});

test("an unreadable file says nothing rather than nothing is left", () => {
  // Reading a truncated write as "no rows" would turn a syntax error into a deletion.
  assert.equal(rust().parseJsonData("p", '[{"id": ', "relations"), null);
  assert.equal(rust().parseJsonData("p", '{"not":"an array"}', "relations"), null);
  const parsed = rust().parseJsonData("p", '[{"id":"r1"},{"noId":true},{"id":"r2"}]', "relations");
  assert.deepEqual(parsed?.rows.map((row) => row.id), ["r1", "r2"]);
});

test("which side moved decides between an update, silence and a conflict", () => {
  const parsed = rust().parseJsonData("p", '[{"id":"r1","note":"the folder version"}]', "relations");
  assert.ok(parsed);
  const stored = [{ id: "r1", note: "the workspace version" }];
  assert.equal(rust().diffJsonData(parsed, []).counts.created, 1);
  assert.equal(rust().diffJsonData(parsed, stored, { origin: () => "folder" }).counts.updated, 1);
  assert.equal(rust().diffJsonData(parsed, stored, { origin: () => "workspace" }).counts.unchanged, 1);
  const both = rust().diffJsonData(parsed, stored, { origin: () => "both" });
  assert.equal(both.entries[0]!.conflictKind, "both-changed");
  // No manifest to consult: never overwrite on a guess.
  assert.equal(rust().diffJsonData(parsed, stored).counts.conflict, 1);
});

test("only a folder-side edit removes a row; an unknown origin never deletes", () => {
  const parsed = rust().parseJsonData("p", '[{"id":"r1"}]', "relations");
  assert.ok(parsed);
  const stored = [{ id: "r1" }, { id: "gone" }];
  assert.equal(rust().diffJsonData(parsed, stored).counts.removed, 0);
  assert.equal(rust().diffJsonData(parsed, stored, { origin: () => "unknown" }).counts.removed, 0);
  const folder = rust().diffJsonData(parsed, stored, { origin: () => "folder" });
  assert.equal(folder.entries.find((entry) => entry.action === "removed")!.existing.id, "gone");
  assert.deepEqual(
    rust().addCounts(folder.counts, { created: 1, updated: 0, unchanged: 0, conflict: 0, removed: 0 }),
    { ...folder.counts, created: folder.counts.created + 1 },
  );
});
