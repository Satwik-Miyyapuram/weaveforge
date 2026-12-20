/**
 * 0.9.15: share keys move from the workspace's `.weaveforge/local/` into each project's own
 * `<project>/.weaveforge/local/`, so they go with the folder and never enter git.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { migrateShareFiles, migrateShareKeyMaps } from "../migrate-share-keys";
import { localMapOf, moveRows, noteSlot } from "../project-local-maps";

const OLD_NOTES = ".weaveforge/local/share-keys.json";
const OLD_PAPERS = ".weaveforge/local/paper-share-keys.json";
const OLD_RUNS = ".weaveforge/local/experiment-share-keys.json";

async function setup(...projects: string[]) {
  const fs = new MemoryWorkspaceFs();
  for (const project of projects) await fs.mkdirp(project);
  await fs.writeFile(OLD_NOTES, JSON.stringify([
    { path: "A/notes/x.note.md", shareKey: "k1" },
    { path: "B/y.note.md", shareKey: "k2" },
    { path: "Gone/z.note.md", shareKey: "k3" },
    { path: "loose.note.md", shareKey: "k4" },
  ]));
  await fs.writeFile(OLD_PAPERS, JSON.stringify([
    { paperId: "A/papers/p.paper.md", shareKey: "pap-1" },
    { paperId: "uuid-1", shareKey: "pap-2" },
  ]));
  await fs.writeFile(OLD_RUNS, JSON.stringify([{ experimentId: "e1", shareKey: "exp-1" }]));
  return fs;
}

async function rows(fs: MemoryWorkspaceFs, path: string): Promise<unknown> {
  return (await fs.stat(path)) ? JSON.parse(await fs.readText(path)) : undefined;
}

test("each row moves into its project's map under its path there", async () => {
  const fs = await setup("A", "B");
  await migrateShareKeyMaps(fs, "B");
  assert.deepEqual(await rows(fs, localMapOf("A", "share-keys.json")), [{ path: "notes/x.note.md", shareKey: "k1" }]);
  assert.deepEqual(await rows(fs, localMapOf("B", "share-keys.json")), [{ path: "y.note.md", shareKey: "k2" }]);
  assert.deepEqual(await rows(fs, localMapOf("A", "paper-share-keys.json")), [{ paperId: "papers/p.paper.md", shareKey: "pap-1" }]);
  assert.deepEqual(await rows(fs, localMapOf("B", "paper-share-keys.json")), [{ paperId: "uuid-1", shareKey: "pap-2" }]);
  assert.deepEqual(await rows(fs, localMapOf("B", "experiment-share-keys.json")), [{ experimentId: "e1", shareKey: "exp-1" }]);
  assert.equal(await fs.stat(OLD_PAPERS), null, "an emptied workspace map is removed");
  assert.equal(await fs.stat(OLD_RUNS), null);
});

test("a project gone from disk loses its rows; a note outside any project stays", async () => {
  const fs = await setup("A", "B");
  await migrateShareKeyMaps(fs, "B");
  assert.equal(await fs.stat("Gone"), null, "no folder is made for an orphan row");
  assert.deepEqual(await rows(fs, OLD_NOTES), [{ path: "loose.note.md", shareKey: "k4" }]);
});

test("a row already in the project's map wins, and a second run changes nothing", async () => {
  const fs = await setup("A", "B");
  await fs.mkdirp("A/.weaveforge/local");
  await fs.writeFile(localMapOf("A", "share-keys.json"), JSON.stringify([{ path: "notes/x.note.md", shareKey: "mine" }]));
  await migrateShareKeyMaps(fs, "A");
  const once = await Promise.all(["A", "B"].map((p) => rows(fs, localMapOf(p, "share-keys.json"))));
  assert.deepEqual(once[0], [{ path: "notes/x.note.md", shareKey: "mine" }]);
  await migrateShareKeyMaps(fs, "A");
  assert.deepEqual(await Promise.all(["A", "B"].map((p) => rows(fs, localMapOf(p, "share-keys.json")))), once);
});

test("with no project open, bare ids wait for the first open project", async () => {
  const fs = await setup("A", "B");
  await migrateShareKeyMaps(fs, "");
  assert.deepEqual(await rows(fs, OLD_PAPERS), [{ paperId: "uuid-1", shareKey: "pap-2" }]);
  assert.deepEqual(await rows(fs, OLD_RUNS), [{ experimentId: "e1", shareKey: "exp-1" }]);
  await migrateShareKeyMaps(fs, "A");
  assert.equal(await fs.stat(OLD_PAPERS), null);
  assert.deepEqual(await rows(fs, localMapOf("A", "experiment-share-keys.json")), [{ experimentId: "e1", shareKey: "exp-1" }]);
});

test("a workspace with no old maps writes nothing", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("A");
  await migrateShareKeyMaps(fs, "A");
  assert.equal(await fs.stat("A/.weaveforge"), null);
});

test("noteSlot puts a note in its project's map and a loose note in the workspace map", () => {
  assert.deepEqual(noteSlot("A/notes/x.md"), { map: "A/.weaveforge/local/share-keys.json", key: "notes/x.md" });
  assert.deepEqual(noteSlot("x.md"), { map: ".weaveforge/local/share-keys.json", key: "x.md" });
});

test("moveRows moves a folder's rows to another map and replaces a clash there", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile("from.json", JSON.stringify([{ path: "d/a.md", shareKey: "k1" }, { path: "dd/b.md", shareKey: "k2" }]));
  await fs.writeFile("to.json", JSON.stringify([{ path: "e/a.md", shareKey: "old" }]));
  await moveRows(fs, { map: "from.json", key: "d" }, { map: "to.json", key: "e" });
  assert.deepEqual(await rows(fs, "from.json"), [{ path: "dd/b.md", shareKey: "k2" }]);
  assert.deepEqual(await rows(fs, "to.json"), [{ path: "e/a.md", shareKey: "k1" }]);
});

async function shared() {
  const fs = await setup("A", "B");
  await migrateShareKeyMaps(fs, "B");
  await fs.writeFile(".weaveforge/local/share-base/k1.md", "base 1");
  await fs.writeFile(".weaveforge/local/share-base/pap-2.md", "base 2");
  await fs.writeFile(".weaveforge/local/share-base/k3.md", "orphan");
  await fs.writeFile(".weaveforge/local/share-history/k1/1700000000000-shared.md", "v1");
  await fs.writeFile(".weaveforge/local/share-history/k1/1700000001000-opened.md", "v2");
  return fs;
}

test("each share's base and history move into the project whose map holds its key", async () => {
  const fs = await shared();
  await migrateShareFiles(fs);
  assert.equal(await fs.readText("A/.weaveforge/local/share-base/k1.md"), "base 1");
  assert.equal(await fs.readText("B/.weaveforge/local/share-base/pap-2.md"), "base 2");
  assert.equal(await fs.readText("A/.weaveforge/local/share-history/k1/1700000000000-shared.md"), "v1");
  assert.equal(await fs.readText("A/.weaveforge/local/share-history/k1/1700000001000-opened.md"), "v2");
  assert.equal(await fs.stat(".weaveforge/local/share-history"), null, "an emptied old folder goes");
  assert.equal(await fs.readText(".weaveforge/local/share-base/k3.md"), "orphan", "a key no project holds stays");
});

test("a file already in the project wins, and a second run changes nothing", async () => {
  const fs = await shared();
  await fs.writeFile("A/.weaveforge/local/share-base/k1.md", "mine");
  await migrateShareFiles(fs);
  assert.equal(await fs.readText("A/.weaveforge/local/share-base/k1.md"), "mine");
  const once = fs.toRecord();
  await migrateShareFiles(fs);
  assert.deepEqual(fs.toRecord(), once);
});

test("with no old share files nothing is written", async () => {
  const fs = await setup("A");
  await migrateShareKeyMaps(fs, "A");
  const once = fs.toRecord();
  await migrateShareFiles(fs);
  assert.deepEqual(fs.toRecord(), once);
});
