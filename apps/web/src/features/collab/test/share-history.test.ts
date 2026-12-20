/**
 * 0.9.12 files sharing: the owner keeps versions of a note's shared copy
 * (when sharing starts, before each bring-in, when the copy is opened, before a
 * restore), so a bad guest edit can be undone from the history list.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { ShareHistory } from "../application/share-history";

function history(limit?: number) {
  const fs = new MemoryWorkspaceFs();
  let now = 1_700_000_000_000;
  const clock = () => (now += 1000);
  return { fs, h: new ShareHistory(fs, clock, limit) };
}

test("a note with no versions lists none, and reading a missing version is null", async () => {
  const { h } = history();
  assert.deepEqual(await h.list("k1"), []);
  assert.equal(await h.read("k1", "nope"), null);
});

test("versions list newest first with when and why, under the local folder", async () => {
  const { fs, h } = history();
  await h.keep("k1", "shared", "one");
  await h.keep("k1", "bring-in", "two");
  const list = await h.list("k1");
  assert.deepEqual(
    list.map((v) => [v.reason, v.at.toISOString()]),
    [
      ["bring-in", new Date(1_700_000_002_000).toISOString()],
      ["shared", new Date(1_700_000_001_000).toISOString()],
    ],
  );
  assert.equal(await h.read("k1", list[0]!.id), "two");
  assert.equal(await h.read("k1", list[1]!.id), "one");
  const files = await fs.list(".weaveforge/local/share-history/k1");
  assert.equal(files.length, 2);
});

test("a version the same as the newest one is not kept again", async () => {
  const { h } = history();
  await h.keep("k1", "shared", "same");
  await h.keep("k1", "opened", "same");
  assert.equal((await h.list("k1")).length, 1);
  await h.keep("k1", "opened", "changed");
  assert.equal((await h.list("k1")).length, 2);
});

test("only the newest versions are kept", async () => {
  const { h } = history(3);
  for (const text of ["a", "b", "c", "d", "e"]) await h.keep("k1", "opened", text);
  const list = await h.list("k1");
  assert.equal(list.length, 3);
  assert.deepEqual(await Promise.all(list.map((v) => h.read("k1", v.id))), ["e", "d", "c"]);
});

test("notes keep separate histories, and dropping one leaves the other", async () => {
  const { h } = history();
  await h.keep("k1", "shared", "one");
  await h.keep("k2", "shared", "two");
  await h.drop("k1");
  await h.drop("k1");
  assert.deepEqual(await h.list("k1"), []);
  assert.equal((await h.list("k2")).length, 1);
});

test("an id from outside the history folder is refused", async () => {
  const { fs, h } = history();
  await fs.writeFile(".weaveforge/local/secret.md", "no");
  assert.equal(await h.read("k1", "../../secret"), null);
  assert.equal(await h.read("k1", "a/b"), null);
});

test("an unknown reason file in the folder is skipped, not shown", async () => {
  const { fs, h } = history();
  await h.keep("k1", "shared", "one");
  await fs.writeFile(".weaveforge/local/share-history/k1/notes.txt", "x");
  assert.equal((await h.list("k1")).length, 1);
});

test("a key that is not a plain name is refused before any file is touched", async () => {
  const { fs, h } = history();
  for (const key of ["../x", "a/b", "a\b", ".."]) {
    await assert.rejects(h.keep(key, "shared", "t"), /not a share key/);
    await assert.rejects(h.list(key), /not a share key/);
  }
  assert.equal(await fs.stat(".weaveforge/local/share-history"), null);
});

test("a project's history lives in that project's local folder (0.9.15)", async () => {
  const fs = new MemoryWorkspaceFs();
  const h = new ShareHistory(fs, () => 1_700_000_000_000, undefined, async () => "Thesis");
  await h.keep("k1", "shared", "one");
  assert.ok(await fs.stat("Thesis/.weaveforge/local/share-history/k1/1700000000000-shared.md"));
  assert.equal(await fs.stat(".weaveforge/local/share-history"), null);
  await h.drop("k1");
  assert.equal(await fs.stat("Thesis/.weaveforge/local/share-history/k1"), null);
});
