import assert from "node:assert/strict";
import { before, test } from "node:test";

import { WorkspacePathError } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { loadTestCore } from "@/lib/test/load-test-core";

import {
  DesktopWorkspaceFs,
  type VaultFileBridge,
} from "../infrastructure/parts";

before(async () => {
  await loadTestCore();
});

/** A bridge backed by the in-memory fs, standing in for the desktop process. */
function bridgeOver(fs: MemoryWorkspaceFs): VaultFileBridge {
  return {
    async readVaultFile(path) {
      return fs.readText(path).catch(() => null);
    },
    async writeVaultFile(path, contents) {
      const dir = path.split("/").slice(0, -1).join("/");
      if (dir) await fs.mkdirp(dir);
      await fs.writeFile(path, contents);
    },
    async readVaultBytes(path) {
      return fs.readFile(path).catch(() => null);
    },
    async writeVaultBytes(path, bytes) {
      const dir = path.split("/").slice(0, -1).join("/");
      if (dir) await fs.mkdirp(dir);
      await fs.writeFile(path, bytes);
    },
    async listVaultFiles(path) {
      return fs.list(path ?? "");
    },
    async statVaultFile(path) {
      return fs.stat(path);
    },
    async removeVaultFile(path) {
      await fs.remove(path);
    },
  };
}

function adapter(): DesktopWorkspaceFs {
  return new DesktopWorkspaceFs(bridgeOver(new MemoryWorkspaceFs()));
}

test("the adapter round trips a file through the bridge", async () => {
  const fs = adapter();
  await fs.writeFile("notes/one.note.md", "hello");
  assert.equal(await fs.readText("notes/one.note.md"), "hello");
  assert.equal((await fs.stat("notes/one.note.md"))?.kind, "file");
});

test("a recursive remove empties a folder before removing it; a plain one leaves a full folder", async () => {
  const fs = adapter();
  await fs.writeFile(".weaveforge/local/share-history/k/1.md", "one");
  await fs.writeFile(".weaveforge/local/share-history/k/sub/2.md", "two");
  await assert.rejects(() => fs.remove(".weaveforge/local/share-history/k"));
  assert.equal(await fs.readText(".weaveforge/local/share-history/k/1.md"), "one");
  await fs.remove(".weaveforge/local/share-history/k", { recursive: true });
  assert.equal(await fs.stat(".weaveforge/local/share-history/k"), null);
  assert.equal(await fs.stat(".weaveforge/local/share-history/k/sub/2.md"), null);
  // A recursive remove of a file behaves like a plain one.
  await fs.writeFile("notes/a.note.md", "a");
  await fs.remove("notes/a.note.md", { recursive: true });
  assert.equal(await fs.stat("notes/a.note.md"), null);
});

test("a checked write is passed to the shell when it has one", async () => {
  const calls: unknown[][] = [];
  const fs = new DesktopWorkspaceFs({
    ...bridgeOver(new MemoryWorkspaceFs()),
    async writeVaultFileIf(...args) {
      calls.push(args);
      return false;
    },
  });
  assert.equal(await fs.writeTextIf("notes/a.note.md", "app", "read"), false);
  assert.deepEqual(calls, [["notes/a.note.md", "app", "read"]]);
});

test("without the shell's checked write, the file is compared before writing", async () => {
  const fs = adapter();
  await fs.writeFile("notes/a.note.md", "edited outside");
  assert.equal(await fs.writeTextIf("notes/a.note.md", "app", "read"), false);
  assert.equal(await fs.readText("notes/a.note.md"), "edited outside");
  assert.equal(await fs.writeTextIf("notes/a.note.md", "app", "edited outside"), true);
  assert.equal(await fs.writeTextIf("notes/new.note.md", "app", null), true);
  assert.equal(await fs.readText("notes/new.note.md"), "app");
});

test("a rename is passed to the shell's native move when it has one", async () => {
  const mem = new MemoryWorkspaceFs();
  await mem.mkdirp("notes");
  await mem.writeFile("notes/a.note.md", "body");
  const calls: unknown[][] = [];
  const fs = new DesktopWorkspaceFs({
    ...bridgeOver(mem),
    async readVaultBytes() {
      throw new Error("a native rename reads nothing");
    },
    async removeVaultFile() {
      throw new Error("a native rename removes nothing");
    },
    async renameVaultFile(...args) {
      calls.push(args);
    },
  });
  await fs.rename("notes/a.note.md", "notes/b.note.md");
  assert.deepEqual(calls, [["notes/a.note.md", "notes/b.note.md"]]);
  await assert.rejects(() => fs.rename("../x.md", "notes/b.note.md"), WorkspacePathError);
});

test("without the shell's native move, a rename copies the bytes then removes", async () => {
  const fs = adapter();
  await fs.writeFile("notes/a.note.md", "body");
  await fs.rename("notes/a.note.md", "notes/b.note.md");
  assert.equal(await fs.readText("notes/b.note.md"), "body");
  assert.equal(await fs.stat("notes/a.note.md"), null);
});

test("renameNew is passed to the shell's no-replace move when it has one", async () => {
  const calls: unknown[][] = [];
  const fs = new DesktopWorkspaceFs({
    ...bridgeOver(new MemoryWorkspaceFs()),
    async renameVaultFileNew(...args) {
      calls.push(args);
      return false;
    },
  });
  assert.equal(await fs.renameNew("notes/a.note.md", "notes/b.note.md"), false);
  assert.deepEqual(calls, [["notes/a.note.md", "notes/b.note.md"]]);
});

test("without the shell's no-replace move, renameNew moves only onto a free name", async () => {
  const fs = adapter();
  await fs.writeFile("notes/a.note.md", "mine");
  await fs.writeFile("notes/b.note.md", "theirs");
  assert.equal(await fs.renameNew("notes/a.note.md", "notes/b.note.md"), false);
  assert.equal(await fs.readText("notes/b.note.md"), "theirs");
  assert.equal(await fs.readText("notes/a.note.md"), "mine");
  assert.equal(await fs.renameNew("notes/a.note.md", "notes/c.note.md"), true);
  assert.equal(await fs.readText("notes/c.note.md"), "mine");
  assert.equal(await fs.stat("notes/a.note.md"), null);
});

test("bytes survive the trip in both directions", async () => {
  const fs = adapter();
  await fs.writeFile("notes/two.note.md", new TextEncoder().encode("héllo"));
  assert.deepEqual(await fs.readFile("notes/two.note.md"), new TextEncoder().encode("héllo"));
  // Not valid UTF-8: a PDF's compressed streams are like this, and would not
  // come back the same through a text channel.
  const binary = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x80, 0x00, 0xc3]);
  await fs.writeFile("papers/pdf/x.pdf", binary);
  assert.deepEqual(await fs.readFile("papers/pdf/x.pdf"), binary);
});

test("a missing file throws on read and stats as null", async () => {
  const fs = adapter();
  // The port's contract is that a missing file throws, while the bridge answers
  // null so that asking about one is not an error in itself.
  await assert.rejects(() => fs.readText("gone.md"));
  assert.equal(await fs.stat("gone.md"), null);
});

test("the adapter refuses a path that leaves the root", async () => {
  const fs = adapter();
  await assert.rejects(() => fs.writeFile("../escape.md", "x"), WorkspacePathError);
  await assert.rejects(() => fs.readText("/etc/passwd"), WorkspacePathError);
  await assert.rejects(() => fs.remove("../escape.md"), WorkspacePathError);
  // An unsafe path is an error rather than a quiet "not there".
  await assert.rejects(() => fs.stat("../escape.md"), WorkspacePathError);
});

test("walk descends where list does not", async () => {
  const fs = adapter();
  await fs.writeFile("a/b/deep.md", "x");
  assert.deepEqual(
    (await fs.list("a")).map((entry) => entry.kind),
    ["dir"],
  );
  const walked: string[] = [];
  for await (const entry of fs.walk("a")) walked.push(entry.path);
  assert.deepEqual(walked, ["a/b/deep.md"]);
});

test("rename copies and then drops the original", async () => {
  const fs = adapter();
  await fs.writeFile("old.md", "body");
  await fs.rename("old.md", "new.md");
  assert.equal(await fs.readText("new.md"), "body");
  assert.equal(await fs.stat("old.md"), null);
});

test("mkdirp is a no-op, and a write still creates its parents", async () => {
  const fs = adapter();
  await fs.mkdirp("nothing/here");
  assert.equal(await fs.stat("nothing/here"), null);
  await fs.writeFile("nothing/here/file.md", "x");
  assert.equal((await fs.stat("nothing/here"))?.kind, "dir");
});

test("a stat the desktop cannot answer is an error, not a missing file (29-04)", async () => {
  const memory = new MemoryWorkspaceFs();
  const failure = new Error("EACCES: permission denied, stat 'notes'");
  const fs = new DesktopWorkspaceFs({
    ...bridgeOver(memory),
    async statVaultFile() {
      throw failure;
    },
  });
  await assert.rejects(() => fs.stat("notes"), (error) => error === failure);
});
