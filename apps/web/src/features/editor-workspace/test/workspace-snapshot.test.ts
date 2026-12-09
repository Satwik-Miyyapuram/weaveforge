/**
 * 0.9.8: the workspace opens on the last load's snapshot and then refreshes from the files,
 * so a reload shows the explorer before the reads finish.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { dropSnapshot, readSnapshot, writeSnapshot } from "../ui/workspace-screen-support";
import type { WorkspaceData } from "../application/parts";

function memoryStorage(limit = Infinity): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => {
      if (v.length > limit) throw new DOMException("full", "QuotaExceededError");
      map.set(k, v);
    },
  };
}

const lazy = (kind: string) => kind === "vault";
const long = "x".repeat(1000);

function data(): WorkspaceData {
  return {
    documents: [
      { kind: "vault", id: "n1", title: "Note", body: long, hydrated: true, path: "Note" },
      { kind: "report", id: "r1", title: "Intro", body: "full report text", hydrated: true, path: "Intro" },
    ] as WorkspaceData["documents"],
    completions: [],
    tree: [{ id: "n1" }] as unknown as WorkspaceData["tree"],
    listsTree: [],
    membership: new Map([["p1", ["l1"]]]),
    withOverleaf: async () => data(),
  };
}

test("a written snapshot reads back per project, with its membership map", () => {
  const storage = memoryStorage();
  writeSnapshot(storage, "proj", data(), lazy);
  const snap = readSnapshot(storage, "proj");
  assert.ok(snap);
  assert.equal(snap.documents.length, 2);
  assert.deepEqual(snap.tree, [{ id: "n1" }]);
  assert.deepEqual([...snap.membership], [["p1", ["l1"]]]);
  assert.equal(snap.withOverleaf, undefined);
  assert.equal(readSnapshot(storage, "other"), null);
});

test("a lazy note keeps only its preview and is marked not hydrated, so it cannot be saved from the snapshot", () => {
  const storage = memoryStorage();
  writeSnapshot(storage, "proj", data(), lazy);
  const [note, report] = readSnapshot(storage, "proj")!.documents;
  assert.equal(note!.hydrated, false);
  assert.equal(note!.body.length, 320);
  assert.equal(report!.body, "full report text");
});

test("no snapshot, a corrupt one, or a full storage never throws", () => {
  assert.equal(readSnapshot(undefined, "proj"), null);
  const storage = memoryStorage(10);
  assert.doesNotThrow(() => writeSnapshot(storage, "proj", data(), lazy));
  assert.equal(readSnapshot(storage, "proj"), null);
  storage.setItem("wf.workspace.snapshot:p", "{bad");
  assert.equal(readSnapshot(storage, "p"), null);
});

test("the screen shows the snapshot before the files load, and refuses saves until they have", () => {
  const src = readFileSync(fileURLToPath(new URL("../ui/workspace-screen.tsx", import.meta.url)), "utf8");
  const snapAt = src.indexOf("readSnapshot(store(), projectId)");
  const reloadAt = src.indexOf("const data = await reload();");
  assert.ok(snapAt > 0 && snapAt < reloadAt, "snapshot is shown before the real load is awaited");
  assert.match(src, /if \(!liveRef\.current\)/);
  assert.match(src, /writeSnapshot\(store\(\), projectId/);
});

test("a new note is checked against the files, not the snapshot, so a stale title never swallows it", () => {
  // A project deleted and made again under its name reopens on the old project's snapshot; a new
  // note named like one of its old notes matched that stale row, so nothing was written (explorer e2e).
  const src = readFileSync(fileURLToPath(new URL("../ui/workspace-screen.tsx", import.meta.url)), "utf8");
  const body = src.slice(src.indexOf("const createNote = useCallback("), src.indexOf("const duplicateActive"));
  assert.match(body, /const known = liveRef\.current \? documents : \(await reload\(\)\)\.documents;/);
  assert.match(body, /\(known \?\? \[\]\)\.find/);
});

test("a deleted project's snapshot is dropped, so a project made again under its name opens empty", () => {
  const storage = memoryStorage();
  writeSnapshot(storage, "proj", data(), lazy);
  writeSnapshot(storage, "other", data(), lazy);
  dropSnapshot(storage, "proj");
  assert.equal(readSnapshot(storage, "proj"), null);
  assert.notEqual(readSnapshot(storage, "other"), null);
  assert.doesNotThrow(() => dropSnapshot(undefined, "proj"));
  const src = readFileSync(fileURLToPath(new URL("../../projects/ui/projects-screen.tsx", import.meta.url)), "utf8");
  const body = src.slice(src.indexOf("async function removeLocalFolder("));
  assert.match(body, /dropSnapshot\(globalThis\.localStorage, project\.id\)/);
});
