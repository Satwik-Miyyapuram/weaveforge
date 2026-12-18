import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { RefusingSecretsStore } from "../refusing-secrets-store";
import { wireFileBackend } from "../wire-file-backend";
import { MemorySettings } from "./memory-settings";
import { testChunkId } from "@/features/ink/test/test-chunk-id";

before(loadTestCore);

const NOTE = "notes/idea.note.md";
const STAMPED_NOTE = "---\nweaveforge-id: abc123\nweaveforge-type: vault_page\ntitle: Idea\n---\nbody\n";

test("wire: opening an opted-in folder copies the owed legacy ink beside its note, then drops the id", async () => {
  const page = testChunkId();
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
  assert.equal(await fs.stat(".ink/abc123"), null, "the old folder goes to the trash once its copy reads back");
});

test("wire: the legacy ink copy on open runs inside the folder lock it is given", async () => {
  const page = testChunkId();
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

test("wire: once the folder's id strip is done, opening a folder with no old .ink folder runs no ink scan", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("notes");
  await fs.writeFile(NOTE, STAMPED_NOTE);
  await fs.mkdirp(".weaveforge");
  await fs.writeFile(".weaveforge/item-id-strip.json", '{"version":1}\n');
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

  assert.equal(held, 0, "no ink scan ran");
});

test("wire: once the id strip is done, open does not wait for the ink scan, which still clears old .ink folders", async () => {
  const page = testChunkId();
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("notes");
  await fs.writeFile(NOTE, STAMPED_NOTE);
  // Only the copy's marker is left: nothing to keep.
  await fs.mkdirp(".ink/yyy888");
  await fs.writeFile(".ink/yyy888/migrated", "notes/idea.note.ink");
  // An old folder no note owns, whose page is nowhere else: it stays.
  await fs.mkdirp(".ink/zzz999");
  await fs.writeFile(`.ink/zzz999/${page}.inkb`, new Uint8Array([1]));
  await fs.mkdirp(".weaveforge");
  await fs.writeFile(".weaveforge/item-id-strip.json", '{"version":1}\n');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let scan: Promise<unknown> | undefined;

  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: { isShared: async () => false },
    inkRun: <T>(fn: () => Promise<T>) => {
      const run = gate.then(fn);
      scan = run;
      return run;
    },
  });
  await files.rawVaultPageRepository.list({});

  assert.ok(scan, "the scan was started");
  assert.ok(await fs.stat(".ink/yyy888"), "open did not wait for the scan");
  release();
  await scan;
  assert.equal(await fs.stat(".ink/yyy888"), null, "the marker-only folder is gone");
  assert.deepEqual([...(await fs.readFile(`.ink/zzz999/${page}.inkb`))], [1], "a page found nowhere else stays");
});
