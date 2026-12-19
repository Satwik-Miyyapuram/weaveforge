/**
 * 0.9.12: a paper's relay share key lives in its project's local map
 * `<project>/.weaveforge/local/paper-share-keys.json` (0.9.15), filed under the paper's id, so the
 * paper file never carries it and a rename keeps the share.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { FilePaperShareKeys } from "../paper-share-keys";

const MAP = "P/.weaveforge/local/paper-share-keys.json";

function setup() {
  const fs = new MemoryWorkspaceFs();
  const stamped: string[] = [];
  // An id-less paper is known by its path until it is stamped with "p1".
  const papers = {
    shareKey: async (ref: string) => {
      stamped.push(ref);
      return ref === "papers/A.paper.md" || ref === "p1" ? "p1" : ref;
    },
    shareKeyOf: async (ref: string) => (ref === "papers/A.paper.md" || ref === "p1" ? "p1" : ref),
  };
  let n = 0;
  const keys = new FilePaperShareKeys(fs, papers, "P", () => `k${++n}`);
  return { fs, keys, stamped };
}

test("an unshared paper has no key and nothing is written to find it", async () => {
  const { fs, keys, stamped } = setup();
  assert.equal(await keys.find("p1"), null);
  assert.equal(await fs.stat(MAP), null);
  assert.deepEqual(stamped, []);
});

test("ensure stamps the paper, files a new key under its id, and returns the same key again", async () => {
  const { fs, keys, stamped } = setup();
  assert.equal(await keys.ensure("papers/A.paper.md"), "pap-k1");
  assert.deepEqual(stamped, ["papers/A.paper.md"]);
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [{ paperId: "p1", shareKey: "pap-k1" }]);
  assert.equal(await keys.ensure("p1"), "pap-k1");
  assert.equal(await keys.find("papers/A.paper.md"), "pap-k1");
});

test("clear drops only that paper's key", async () => {
  const { fs, keys } = setup();
  await keys.ensure("p1");
  await keys.ensure("p2");
  await keys.clear("p1");
  await keys.clear("p1");
  assert.equal(await keys.find("p1"), null);
  assert.equal(await keys.find("p2"), "pap-k2");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [{ paperId: "p2", shareKey: "pap-k2" }]);
});

test("a hand-edited key that is not a share key is refused, not sent to the relay", async () => {
  const { fs, keys } = setup();
  await fs.mkdirp("P/.weaveforge/local");
  await fs.writeFile(MAP, JSON.stringify([{ paperId: "p1", shareKey: "../x" }]));
  await assert.rejects(keys.ensure("p1"), /not a share key/);
  await assert.rejects(keys.find("p1"), /not a share key/);
});

test("a new key carries the paper prefix, so a recipient's /shared can tell it from a note", async () => {
  const fs = new MemoryWorkspaceFs();
  const papers = { shareKey: async (ref: string) => ref, shareKeyOf: async (ref: string) => ref };
  const keys = new FilePaperShareKeys(fs, papers, "P");
  const key = await keys.ensure("p1");
  assert.match(key, /^pap-[0-9a-f-]{36}$/);
});

test("a paper key from before the prefix is replaced, so its share lists as a paper again", async () => {
  const { fs, keys } = setup();
  await fs.mkdirp("P/.weaveforge/local");
  await fs.writeFile(MAP, JSON.stringify([{ paperId: "p1", shareKey: "0123abcd-0000-4000-8000-000000000000" }]));
  // find still reports the old key, so the caller can move that key's grants.
  assert.equal(await keys.find("p1"), "0123abcd-0000-4000-8000-000000000000");
  assert.equal(await keys.ensure("p1"), "pap-k1");
  assert.deepEqual(JSON.parse(await fs.readText(MAP)), [{ paperId: "p1", shareKey: "pap-k1" }]);
  assert.equal(await keys.ensure("p1"), "pap-k1");
});

test("oldKeyed lists the papers whose key predates the prefix, so the owner's app can re-key them", async () => {
  const { fs, keys } = setup();
  assert.deepEqual(await keys.oldKeyed(), []);
  await fs.mkdirp("P/.weaveforge/local");
  await fs.writeFile(
    MAP,
    JSON.stringify([
      { paperId: "p1", shareKey: "0123abcd-0000-4000-8000-000000000000" },
      { paperId: "p2", shareKey: "pap-k9" },
    ]),
  );
  assert.deepEqual(await keys.oldKeyed(), ["p1"]);
  await keys.ensure("p1");
  assert.deepEqual(await keys.oldKeyed(), []);
});

test("a paper in another project keeps its key in that project's map under its path there", async () => {
  const { fs, keys } = setup();
  await fs.mkdirp("Q/.weaveforge/local");
  await fs.writeFile("Q/.weaveforge/local/paper-share-keys.json", JSON.stringify([{ paperId: "papers/x.paper.md", shareKey: "0123abcd-0000-4000-8000-000000000000" }]));
  assert.equal(await keys.find("Q/papers/x.paper.md"), "0123abcd-0000-4000-8000-000000000000");
  assert.equal(await keys.ensure("Q/papers/x.paper.md"), "pap-k1");
  assert.deepEqual(JSON.parse(await fs.readText("Q/.weaveforge/local/paper-share-keys.json")), [{ paperId: "papers/x.paper.md", shareKey: "pap-k1" }]);
  assert.equal(await fs.stat(MAP), null);
});

test("oldKeyed gives the open project's papers by their full id", async () => {
  const { fs, keys } = setup();
  await fs.mkdirp("P/.weaveforge/local");
  await fs.writeFile(MAP, JSON.stringify([{ paperId: "papers/y.paper.md", shareKey: "0123abcd-0000-4000-8000-000000000000" }]));
  assert.deepEqual(await keys.oldKeyed(), ["P/papers/y.paper.md"]);
});

test("with no project open a bare paper id has no key and none can be made", async () => {
  const fs = new MemoryWorkspaceFs();
  const papers = { shareKey: async (ref: string) => ref, shareKeyOf: async (ref: string) => ref };
  const keys = new FilePaperShareKeys(fs, papers, "");
  assert.equal(await keys.find("p1"), null);
  await assert.rejects(keys.ensure("p1"), /Open a project/);
  assert.deepEqual(await keys.oldKeyed(), []);
});
