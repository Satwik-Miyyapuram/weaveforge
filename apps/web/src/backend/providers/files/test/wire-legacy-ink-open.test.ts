import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { typedCore } from "@/lib/rust-core";
import { RefusingSecretsStore } from "../refusing-secrets-store";
import { wireFileBackend } from "../wire-file-backend";
import { MemorySettings } from "./memory-settings";

before(loadTestCore);

const NOTE = "notes/idea.note.md";
const STAMPED_NOTE = "---\nweaveforge-id: abc123\nweaveforge-type: vault_page\ntitle: Idea\n---\nbody\n";

test("wire: opening an opted-in folder copies the owed legacy ink beside its note, then drops the id", async () => {
  const page = typedCore().newInkChunkId();
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("notes");
  await fs.writeFile(NOTE, STAMPED_NOTE);
  await fs.mkdirp(".ink/abc123");
  await fs.writeFile(`.ink/abc123/${page}.inkb`, new Uint8Array([1, 2, 3]));

  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: { isShared: async () => false },
  });
  // Any read of an item file runs the open pass; no lookup of the ink is needed.
  await files.rawVaultPageRepository.list({});

  assert.deepEqual([...(await fs.readFile(`notes/idea.note.ink/${page}.inkb`))], [1, 2, 3], "the page is copied beside the note");
  assert.doesNotMatch(await fs.readText(NOTE), /weaveforge-id/, "the id is dropped once its ink is copied");
  assert.deepEqual([...(await fs.readFile(`.ink/abc123/${page}.inkb`))], [1, 2, 3], "the old folder is left as it was");
});

test("wire: the legacy ink copy on open runs inside the folder lock it is given", async () => {
  const page = typedCore().newInkChunkId();
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("notes");
  await fs.writeFile(NOTE, STAMPED_NOTE);
  await fs.mkdirp(".ink/abc123");
  await fs.writeFile(`.ink/abc123/${page}.inkb`, new Uint8Array([1, 2, 3]));
  let held = 0;

  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: { isShared: async () => false },
    inkRun: async (fn) => {
      held += 1;
      return fn();
    },
  });
  await files.rawVaultPageRepository.list({});

  assert.equal(held, 1, "the copy took the lock once");
  assert.deepEqual([...(await fs.readFile(`notes/idea.note.ink/${page}.inkb`))], [1, 2, 3]);
});
