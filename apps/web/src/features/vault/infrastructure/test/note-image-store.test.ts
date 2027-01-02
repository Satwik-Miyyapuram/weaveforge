import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { BlobNotFoundError } from "@weaveforge/core";
import { loadTestCore } from "@/lib/test/load-test-core";
import type { IVaultAssetStore } from "@/features/vault/domain/vault-assets";
import { NoteImageAssetStore } from "../note-image-store";

before(loadTestCore);

const NOTE = "thesis/notes/Untitled (2).note.md";
const DIR = "thesis/notes/Untitled (2).note.ink";
const DRAFT = "thesis/.weaveforge/log-draft.md";
const OLD = "8d731734-bdcd-4f08-b648-efd15fdf75da/thesis/x.note.md/f9280d0d-c077-48a9-b609-99f07c32187f.webp";

function bucket() {
  const calls: string[] = [];
  const store: IVaultAssetStore = {
    upload: async (pageId) => (calls.push(`upload ${pageId}`), "bucket/key.png"),
    remove: async (path) => void calls.push(`remove ${path}`),
    signedUrls: async (paths) => paths.map((p) => `https://signed/${p}`),
    fetchBlob: async (path) => (calls.push(`fetch ${path}`), new Blob(["B"])),
    fetchBlobs: async (paths) => new Map(paths.map((p) => [p, new Blob(["B"])])),
  };
  return { store, calls };
}

function make(fs: MemoryWorkspaceFs | null, pathOf: (id: string) => Promise<string | null> = async () => NOTE) {
  const b = bucket();
  return { store: new NoteImageAssetStore(() => fs, pathOf, b.store), calls: b.calls };
}

const blob = (s: string) => new Blob([s]);
const text = async (b: Blob) => new TextDecoder().decode(new Uint8Array(await b.arrayBuffer()));

test("upload writes image-<n> into the note's ink folder and returns its encoded path", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(`${DIR}/page-1.inkb`, new Uint8Array([1]));
  const { store } = make(fs);
  assert.equal(await store.upload("n-1", blob("one"), "PNG"), "thesis/notes/Untitled%20%282%29.note.ink/image-1.png");
  assert.equal(await store.upload("n-1", blob("two"), "webp"), "thesis/notes/Untitled%20%282%29.note.ink/image-2.webp");
  assert.equal(await fs.readText(`${DIR}/image-2.webp`), "two");
});

test("a canvas page's pictures go in <name>.canvas.ink", async () => {
  const fs = new MemoryWorkspaceFs();
  const { store } = make(fs, async () => null);
  assert.equal(await store.upload("thesis/board.canvas", blob("c"), "png"), "thesis/board.canvas.ink/image-1.png");
});

test("no folder open, a page it cannot place, or an odd extension go to the bucket store", async () => {
  const none = make(null);
  assert.equal(await none.store.upload("n-1", blob("x"), "png"), "bucket/key.png");
  const fs = new MemoryWorkspaceFs();
  const unplaced = make(fs, async () => "thesis/paper.pdf");
  assert.equal(await unplaced.store.upload("n-1", blob("x"), "png"), "bucket/key.png");
  const odd = make(fs);
  assert.equal(await odd.store.upload("n-1", blob("x"), "../png"), "bucket/key.png");
  assert.deepEqual(await files(fs), []);
});

test("fetch reads a note picture from the folder with its type; an old ref goes to the bucket", async () => {
  const fs = new MemoryWorkspaceFs();
  const { store, calls } = make(fs);
  const ref = await store.upload("n-1", blob("pic"), "webp");
  const got = await store.fetchBlob(ref);
  assert.equal(got.type, "image/webp");
  assert.equal(await text(got), "pic");
  await store.fetchBlob(OLD);
  assert.deepEqual(calls, [`fetch ${OLD}`]);
});

test("a missing note picture is BlobNotFoundError, and fetchBlobs leaves it out", async () => {
  const fs = new MemoryWorkspaceFs();
  const { store } = make(fs);
  const missing = "thesis/notes/X.note.ink/image-9.png";
  await assert.rejects(store.fetchBlob(missing), BlobNotFoundError);
  const ref = await store.upload("n-1", blob("pic"), "png");
  const got = await store.fetchBlobs([ref, missing, OLD]);
  assert.deepEqual([...got.keys()].sort(), [OLD, ref].sort());
});

test("signedUrls: none for note pictures, the bucket's for the rest", async () => {
  const { store } = make(new MemoryWorkspaceFs());
  assert.deepEqual(await store.signedUrls(["a/b.note.ink/image-1.png", OLD]), [null, `https://signed/${OLD}`]);
});

test("remove trashes a note picture; an old ref goes to the bucket", async () => {
  const fs = new MemoryWorkspaceFs();
  const { store, calls } = make(fs);
  const ref = await store.upload("n-1", blob("pic"), "png");
  await store.remove(ref);
  assert.equal(await fs.stat(`${DIR}/image-1.png`), null);
  assert.ok((await files(fs)).some((p) => p.startsWith(".weaveforge/trash/")));
  await store.remove(OLD);
  assert.deepEqual(calls, [`remove ${OLD}`]);
});

async function files(fs: MemoryWorkspaceFs): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of fs.walk("")) out.push(entry.path);
  return out;
}

test("a report section's and a log entry's pictures go in their own ink folder; an unsaved entry goes to the bucket", async () => {
  const fs = new MemoryWorkspaceFs();
  const report = make(fs, async () => "thesis/report/Method.report.md");
  assert.equal(await report.store.upload("s-1", blob("r"), "png"), "thesis/report/Method.report.ink/image-1.png");
  const log = make(fs, async () => "thesis/logbook/2026/12/2026-12-18.log.md");
  assert.equal(await log.store.upload("e-1", blob("l"), "webp"), "thesis/logbook/2026/12/2026-12-18.log.ink/image-1.webp");
  const unsaved = make(fs, async () => null);
  assert.equal(await unsaved.store.upload("0b6a1c3e-1f2a-4b5c-8d9e-0f1a2b3c4d5e", blob("u"), "png"), "bucket/key.png");
});

test("adopt moves a staged picture into the page's ink folder as its next image-<n>, then trashes the staged one", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(`${DIR}/image-1.png`, "old");
  const { store } = make(fs, async (id) => (id === "n-1" ? NOTE : null));
  const staged = await store.upload(DRAFT, blob("new"), "png");
  assert.equal(staged, "thesis/.weaveforge/log-draft.ink/image-1.png");
  assert.equal(await store.adopt(staged, DRAFT, "n-1"), "thesis/notes/Untitled%20%282%29.note.ink/image-2.png");
  assert.equal(await fs.readText(`${DIR}/image-2.png`), "new");
  assert.equal(await fs.stat("thesis/.weaveforge/log-draft.ink/image-1.png"), null, "the staged copy is gone");
});

test("adopt moves only the draft's pictures: another page's, a bucket ref, and a missing file stay as they are", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(`${DIR}/image-1.png`, "x");
  await fs.writeFile("thesis/other.ink/image-1.png", "y");
  const { store } = make(fs, async (id) => (id === "n-1" ? NOTE : null));
  const own = "thesis/notes/Untitled%20%282%29.note.ink/image-1.png";
  assert.equal(await store.adopt(own, DRAFT, "n-1"), own);
  assert.equal(await store.adopt("thesis/other.ink/image-1.png", DRAFT, "n-1"), "thesis/other.ink/image-1.png");
  assert.equal(await fs.readText("thesis/other.ink/image-1.png"), "y");
  assert.equal(await store.adopt(OLD, DRAFT, "n-1"), OLD);
  const gone = "thesis/.weaveforge/log-draft.ink/image-3.png";
  assert.equal(await store.adopt(gone, DRAFT, "n-1"), gone);
  assert.equal(await make(null).store.adopt(gone, DRAFT, "n-1"), gone);
});

test("concurrent uploads to the same page serialize and claim distinct image-<n> names without read-back failure", async () => {
  const fs = new MemoryWorkspaceFs();
  const { store } = make(fs, async () => NOTE);
  const [a, b, c] = await Promise.all([
    store.upload("n-1", blob("first-payload"), "png"),
    store.upload("n-1", blob("second-payload"), "png"),
    store.upload("n-1", blob("third-payload"), "png"),
  ]);
  assert.equal(new Set([a, b, c]).size, 3, "each concurrent upload gets a distinct path");
  assert.equal(await fs.readText(`${DIR}/image-1.png`), "first-payload");
  assert.equal(await fs.readText(`${DIR}/image-2.png`), "second-payload");
  assert.equal(await fs.readText(`${DIR}/image-3.png`), "third-payload");
});
