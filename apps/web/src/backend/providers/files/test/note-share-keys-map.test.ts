import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { FileNoteShareKeys, moveNoteShareKeys } from "../note-share-keys";

const PATH = "P/notes/A.note.md";
/** 0.9.15: the note's project keeps its map; rows are keyed by the path inside the project. */
const MAP = "P/.weaveforge/local/share-keys.json";
const WORKSPACE_MAP = ".weaveforge/local/share-keys.json";
const NOTE = "---\nweaveforge-id: n1\ntitle: A\n---\nBody\n";

async function setup(text = NOTE) {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(PATH, text);
  const keys = new FileNoteShareKeys(fs, { pathOf: async (id) => (id === "n1" ? PATH : null) }, () => "k-new");
  return { fs, keys };
}

test("share keeps the note file bytes unchanged and records the key in the local map", async () => {
  const { fs, keys } = await setup();
  assert.equal(await keys.ensure("n1"), "k-new");
  assert.equal(await fs.readText(PATH), NOTE, "note file untouched");
  const map = JSON.parse(await fs.readText(MAP));
  assert.deepEqual(map, [{ path: "notes/A.note.md", shareKey: "k-new" }]);
  assert.equal(await keys.find("n1"), "k-new");
  assert.equal(await keys.ensure("n1"), "k-new");
  assert.equal(await fs.readText(PATH), NOTE, "second ensure still leaves the note alone");
});

test("unshare removes the map entry and leaves the note file unchanged", async () => {
  const { fs, keys } = await setup();
  await keys.ensure("n1");
  await keys.clear("n1");
  assert.equal(await fs.readText(PATH), NOTE);
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), []);
  assert.equal(await keys.find("n1"), null);
});

test("a legacy weaveforge-share line is read as shared and is never rewritten", async () => {
  const legacy = "---\nweaveforge-id: n1\nweaveforge-share: \"abc_1\"\ntitle: A\n---\nBody\n";
  const { fs, keys } = await setup(legacy);
  assert.equal(await keys.find("n1"), "abc_1");
  assert.equal(await keys.ensure("n1"), "abc_1");
  assert.equal(await fs.readText(PATH), legacy);
  assert.equal(await fs.stat(MAP), null, "no map written for a legacy key");
});

test("unshare of a legacy-shared note stops the share without touching the note file", async () => {
  const legacy = "---\nweaveforge-id: n1\nweaveforge-share: \"abc_1\"\n---\nBody\n";
  const { fs, keys } = await setup(legacy);
  await keys.clear("n1");
  assert.equal(await keys.find("n1"), null);
  assert.equal(await fs.readText(PATH), legacy);
  assert.equal(await keys.ensure("n1"), "k-new", "a later share gets a fresh key");
});

test("a renamed project carries the 0.9.14 workspace rows of the notes inside it, and only those", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(WORKSPACE_MAP, JSON.stringify([
    { path: "ProjA/notes/A.note.md", shareKey: "k1" },
    { path: "ProjA2/B.note.md", shareKey: "k2" },
    { path: "ProjA", shareKey: "k3" },
  ]));
  await moveNoteShareKeys(fs, "ProjA", "ProjB");
  assert.deepEqual(JSON.parse(await fs.readText(WORKSPACE_MAP)), [
    { path: "ProjB/notes/A.note.md", shareKey: "k1" },
    { path: "ProjA2/B.note.md", shareKey: "k2" },
    { path: "ProjB", shareKey: "k3" },
  ]);
});

test("moving a folder with no shared notes leaves the map unwritten", async () => {
  const fs = new MemoryWorkspaceFs();
  await moveNoteShareKeys(fs, "ProjA", "ProjB");
  await moveNoteShareKeys(fs, "P/notes", "P/n2");
  assert.equal(await fs.stat(WORKSPACE_MAP), null);
  assert.equal(await fs.stat(MAP), null);
});

test("a folder moved inside its project rekeys that project's rows", async () => {
  const { fs, keys } = await setup();
  await keys.ensure("n1");
  await moveNoteShareKeys(fs, "P/notes", "P/n2");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [{ path: "n2/A.note.md", shareKey: "k-new" }]);
});

test("a note moved to another project takes its key into that project's map", async () => {
  const { fs, keys } = await setup();
  await keys.ensure("n1");
  await keys.move(PATH, "Q/A.note.md");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), []);
  assert.deepEqual(JSON.parse(await fs.readText("Q/.weaveforge/local/share-keys.json")), [{ path: "A.note.md", shareKey: "k-new" }]);
});

test("a note moved to another project takes its bring-in base and copy history along", async () => {
  const { fs, keys } = await setup();
  await keys.ensure("n1");
  await fs.writeFile("P/.weaveforge/local/share-base/k-new.md", "base");
  await fs.writeFile("P/.weaveforge/local/share-history/k-new/1700000000000-shared.md", "v1");
  await keys.move(PATH, "Q/A.note.md");
  assert.equal(await fs.readText("Q/.weaveforge/local/share-base/k-new.md"), "base");
  assert.equal(await fs.readText("Q/.weaveforge/local/share-history/k-new/1700000000000-shared.md"), "v1");
  assert.equal(await fs.stat("P/.weaveforge/local/share-base/k-new.md"), null);
  assert.equal(await fs.stat("P/.weaveforge/local/share-history/k-new"), null);
});

test("every use waits for the move of the old workspace map", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(PATH, NOTE);
  const order: string[] = [];
  const keys = new FileNoteShareKeys(fs, { pathOf: async () => PATH }, () => "k", async () => {
    order.push("ready");
  });
  await keys.find("n1");
  await keys.ensure("n1");
  await keys.clear("n1");
  await keys.move(PATH, "P/B.note.md");
  assert.deepEqual(order, ["ready", "ready", "ready", "ready"]);
});
