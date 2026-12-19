import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { FileNoteShareKeys } from "../note-share-keys";

const PATH = "P/notes/A.note.md";
const NOTE = "---\nweaveforge-id: n1\ntitle: A\n---\nBody\n";

async function setup(text = NOTE) {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(PATH, text);
  const keys = new FileNoteShareKeys(fs, { pathOf: async (id) => (id === "n1" ? PATH : null) }, () => "k-new");
  return { fs, keys };
}

test("a note without a key finds none; ensure stores one in the local map, never the note", async () => {
  const { fs, keys } = await setup();
  assert.equal(await keys.find("n1"), null);
  assert.equal(await keys.ensure("n1"), "k-new");
  assert.equal(await fs.readText(PATH), NOTE, "note bytes unchanged");
  assert.equal(await keys.find("n1"), "k-new");
  assert.equal(await keys.ensure("n1"), "k-new");
});

test("an existing key is kept, even a plain hand-typed one", async () => {
  const { keys } = await setup("---\nweaveforge-id: n1\nweaveforge-share: abc_1\n---\nB\n");
  assert.equal(await keys.find("n1"), "abc_1");
  assert.equal(await keys.ensure("n1"), "abc_1");
});

test("an unknown note or a key the relay cannot take is an error, never a silent new key", async () => {
  const { keys } = await setup("---\nweaveforge-id: n1\nweaveforge-share: \"bad key\"\n---\nB\n");
  await assert.rejects(keys.ensure("n1"), /share key/);
  await assert.rejects(keys.ensure("missing"), /not found/);
  assert.equal(await keys.find("missing"), null);
});

test("clear hides a legacy frontmatter key without touching the note; clearing again is a no-op", async () => {
  const legacy = "---\nweaveforge-id: n1\nweaveforge-share: \"k1\"\ntitle: A\n---\nBody\n";
  const { fs, keys } = await setup(legacy);
  await keys.clear("n1");
  assert.equal(await fs.readText(PATH), legacy, "note bytes unchanged");
  assert.equal(await keys.find("n1"), null);
  await keys.clear("n1");
  assert.equal(await fs.readText(PATH), legacy, "note bytes unchanged");
  assert.equal(await keys.find("n1"), null);
  await keys.clear("missing");
});
