import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { markerPath } from "@/features/papers/infrastructure/paper-id-strip";
import { RefusingSecretsStore } from "../refusing-secrets-store";
import { wireFileBackend } from "../wire-file-backend";
import { MemorySettings } from "./memory-settings";

before(loadTestCore);

const ROOT = "";
const ALPHA = "papers/alpha.paper.md";
const STAMPED = "---\nweaveforge-id: p-1\nweaveforge-type: paper\nwf: 99\ntitle: Alpha\n---\nbody\n";

async function workspace(): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(ALPHA, STAMPED);
  return fs;
}

test("wire: a folder the caller does not opt in never has its paper ids stripped", async () => {
  const fs = await workspace();
  const files = wireFileBackend({ fs, settings: new MemorySettings(), secrets: new RefusingSecretsStore() });
  const papers = await files.paperRepository.list();
  assert.equal(papers.length, 1);
  assert.match(await fs.readText(ALPHA), /weaveforge-id: p-1/);
  assert.equal(await fs.stat(markerPath(ROOT)), null);
});

test("wire: an opted-in folder strips the stamped id on its first read", async () => {
  const fs = await workspace();
  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: { isShared: async () => false },
  });
  await files.paperRepository.list();
  assert.doesNotMatch(await fs.readText(ALPHA), /weaveforge-id/);
  assert.ok(await fs.stat(markerPath(ROOT)));
});

test("wire: when share state cannot be read the paper keeps its id and reads still work", async () => {
  const fs = await workspace();
  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: {
      isShared: async () => {
        throw new Error("signed out");
      },
    },
  });
  const papers = await files.paperRepository.list();
  assert.equal(papers.length, 1);
  assert.match(await fs.readText(ALPHA), /weaveforge-id: p-1/);
  assert.equal(await fs.stat(markerPath(ROOT)), null);
});

test("wire: onStripped hears the old id to path map", async () => {
  const fs = await workspace();
  const heard: Record<string, string>[] = [];
  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: { isShared: async () => false, onStripped: (moved) => void heard.push(moved) },
  });
  await files.paperRepository.list();
  assert.deepEqual(heard, [{ "p-1": ALPHA }]);
});

const NOTE = "notes/idea.note.md";
const LOG = "logbook/2026/10/2026-10-10--abc123.log.md";
const STAMPED_NOTE = "---\nweaveforge-id: n-1\nweaveforge-type: vault_page\ntitle: Idea\n---\nbody\n";
const STAMPED_LOG = `---\nweaveforge-id: l-1\nweaveforge-type: log_entry\ntitle: Day\nlinks: [{"kind":"paper","id":"p-1"},{"kind":"vault_page","id":"n-1"}]\n---\nbody\n`;

test("wire: an opted-in folder drops item ids after the paper pass and links name paths", async () => {
  const fs = await workspace();
  await fs.writeFile(NOTE, STAMPED_NOTE);
  await fs.writeFile(LOG, STAMPED_LOG);
  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: { isShared: async () => false },
  });
  const notes = await files.rawVaultPageRepository.list({});
  assert.deepEqual(notes.map((note) => note.id), [NOTE]);
  for (const path of [ALPHA, NOTE, LOG]) assert.doesNotMatch(await fs.readText(path), /weaveforge-id/, path);
  const links = JSON.parse(/^links: (.*)$/m.exec(await fs.readText(LOG))![1]!);
  assert.deepEqual(links, [
    { kind: "paper", id: ALPHA },
    { kind: "vault_page", id: NOTE },
  ]);
});

test("wire: a folder the caller does not opt in keeps its item ids", async () => {
  const fs = await workspace();
  await fs.writeFile(NOTE, STAMPED_NOTE);
  const files = wireFileBackend({ fs, settings: new MemorySettings(), secrets: new RefusingSecretsStore() });
  await files.rawVaultPageRepository.list({});
  assert.match(await fs.readText(NOTE), /weaveforge-id: n-1/);
});
