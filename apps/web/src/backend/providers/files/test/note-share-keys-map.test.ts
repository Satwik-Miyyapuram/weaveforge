import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { FileNoteShareKeys, moveNoteShareKeys } from "../note-share-keys";

const PATH = "notes/A.note.md";
const MAP = ".weaveforge/local/share-keys.json";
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
  assert.deepEqual(map, [{ path: PATH, shareKey: "k-new" }]);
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

test("a moved folder carries the share keys of the notes inside it, and only those", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(MAP, JSON.stringify([
    { path: "ProjA/notes/A.note.md", shareKey: "k1" },
    { path: "ProjA2/B.note.md", shareKey: "k2" },
    { path: "ProjA", shareKey: "k3" },
  ]));
  await moveNoteShareKeys(fs, "ProjA", "ProjB");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [
    { path: "ProjB/notes/A.note.md", shareKey: "k1" },
    { path: "ProjA2/B.note.md", shareKey: "k2" },
    { path: "ProjB", shareKey: "k3" },
  ]);
});

test("moving a folder with no shared notes leaves the map unwritten", async () => {
  const fs = new MemoryWorkspaceFs();
  await moveNoteShareKeys(fs, "ProjA", "ProjB");
  assert.equal(await fs.stat(MAP), null);
});
