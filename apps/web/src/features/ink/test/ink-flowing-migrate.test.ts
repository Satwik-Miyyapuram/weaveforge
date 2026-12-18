/**
 * Moving a paged ink note to a flowing one (plan `ink-flowing-a4.md` §5 step
 * 7): every stroke lands where it was, a failed check puts the note back
 * byte for byte, a second run does nothing, and a page background or text
 * past page 1 keeps the note paged.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { INK_PACK_TOLERANCE, decodeInkChunk, decodeInkFlowChunk, encodeInkChunk, pageFromChunk, type InkPage } from "@weaveforge/core";

import { MemoryInkChunkStore } from "../application/parts-1";
import { loadFlowingNote } from "../ui/ink-flowing-note";
import { migrateToFlowingNote } from "../ui/ink-flowing-migrate";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";
import { testChunkId } from "./test-chunk-id";

before(loadTestCore);

const NOTE = "01HZZZZZZZZZZZZZZZZZZZZZZZ";
const oneRow = () => 1;

function sheet(...strokes: number[][]): InkPage {
  return {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: strokes.map((points) => ({
      points,
      pressures: points.filter((_, i) => i % 2 === 0).map(() => 128),
      width: 20,
      tool: "pen",
      colour: "blue",
      t0: 0,
      shape: "none",
      lineIndex: 0,
    })),
    lines: [],
  };
}

/** A version 1 note: one chunk per page, as a paged note stores it. */
async function pagedNote(pages: InkPage[]) {
  const store = new MemoryInkChunkStore();
  const pageOrder: string[] = [];
  for (const page of pages) {
    const id = testChunkId();
    await store.write(NOTE, id, await encodeInkChunk(page));
    pageOrder.push(id);
  }
  return { store, meta: { ...typedCore().defaultInkNoteMeta(), pages: pages.length, pageOrder } };
}

async function snapshot(store: MemoryInkChunkStore): Promise<Map<string, Uint8Array | null>> {
  const out = new Map<string, Uint8Array | null>();
  for (const id of await store.list(NOTE)) out.set(id, await store.read(NOTE, id));
  return out;
}

function recordingBackup() {
  const saved: Map<string, Uint8Array>[] = [];
  return { saved, backup: async (chunks: ReadonlyMap<string, Uint8Array>) => void saved.push(new Map(chunks)) };
}

const noCommit = async () => {};

const near = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= INK_PACK_TOLERANCE);

test("a three-page note with text on page 1 flows with every stroke where it was, and no page markers", async () => {
  const strokes = [[400, 300, 420, 310], [500, 1500], [600, 2000, 610, 2010]];
  const { store, meta } = await pagedNote(strokes.map((points) => sheet(points)));
  const { saved, backup } = recordingBackup();
  const text = await migrateToFlowingNote(store, NOTE, meta, ["alpha", "", ""], oneRow, backup, noCommit);
  assert.ok(text, "migrated");
  assert.equal(text.length, 1, "one text page");
  assert.ok(!text[0]!.includes("<!-- page"));
  assert.equal(saved.length, 1, "backed up once, before writing");
  assert.equal(saved[0]!.size, 3);
  for (const id of meta.pageOrder) await decodeInkFlowChunk((await store.read(NOTE, id))!);
  const loaded = await loadFlowingNote(store, NOTE, meta, text, oneRow);
  assert.ok(loaded);
  assert.equal(loaded.pages.length, 3);
  for (const [k, points] of strokes.entries()) {
    const got: (readonly number[])[] = pageFromChunk(await decodeInkChunk(loaded.pages[k]!.chunk!)).strokes.map((s) => s.points);
    assert.equal(got.length, 1, `sheet ${k} has its stroke`);
    assert.ok(near(got[0]!, points), `sheet ${k}: ${got[0]} vs ${points}`);
  }
  assert.equal(text[0]!.trim(), "alpha");
  assert.deepEqual(loaded.layout.blocks.map((b) => b.top), [120]);
});

test("a note of ink only flows with its strokes in place", async () => {
  const { store, meta } = await pagedNote([sheet([100, 100]), sheet([200, 2800])]);
  const text = await migrateToFlowingNote(store, NOTE, meta, [""], oneRow, recordingBackup().backup, noCommit);
  assert.ok(text);
  const loaded = await loadFlowingNote(store, NOTE, meta, text, oneRow);
  assert.ok(loaded);
  const second = pageFromChunk(await decodeInkChunk(loaded.pages[1]!.chunk!)).strokes;
  assert.ok(near(second[0]!.points, [200, 2800]));
});

test("a failed check restores every chunk byte for byte and keeps the note paged", async () => {
  const { store, meta } = await pagedNote([sheet([400, 2800]), sheet([500, 500])]);
  const before = await snapshot(store);
  // A disk that drops the last byte of every new chunk: the read-back fails.
  const kept = new Set([...before.values()]);
  const write = store.write.bind(store);
  store.write = (note, id, bytes) => write(note, id, kept.has(bytes) ? bytes : bytes.slice(0, -1));
  const { saved, backup } = recordingBackup();
  const text = await migrateToFlowingNote(store, NOTE, meta, ["a\n\nz", ""], oneRow, backup, noCommit);
  assert.equal(text, null);
  assert.equal(saved.length, 1, "the backup was taken");
  assert.deepEqual(await snapshot(store), before);
});

test("a body that cannot be saved puts the chunks back", async () => {
  const { store, meta } = await pagedNote([sheet([400, 300]), sheet([500, 500])]);
  const before = await snapshot(store);
  const bodies: string[] = [];
  const failing = async (body: string) => {
    bodies.push(body);
    throw new Error("disk full");
  };
  assert.equal(await migrateToFlowingNote(store, NOTE, meta, ["alpha", ""], oneRow, recordingBackup().backup, failing), null);
  assert.equal(bodies.length, 1, "the save was tried with the flowing body");
  assert.deepEqual(await snapshot(store), before);
});

test("a second run does nothing", async () => {
  const { store, meta } = await pagedNote([sheet([400, 300]), sheet([500, 500])]);
  const text = await migrateToFlowingNote(store, NOTE, meta, ["alpha", ""], oneRow, recordingBackup().backup, noCommit);
  assert.ok(text);
  const after = await snapshot(store);
  const { saved, backup } = recordingBackup();
  assert.equal(await migrateToFlowingNote(store, NOTE, meta, text, oneRow, backup, noCommit), null);
  assert.equal(saved.length, 0);
  assert.deepEqual(await snapshot(store), after);
});

test("a note with a page background, figures past page 1, or text past page 1 stays paged", async () => {
  const cases: string[][] = [
    ["![page background](vault:p/scan.png)\nnotes", "b"],
    ["a", "![figure x=10 y=20 w=100 h=80](vault:p/fig.png)"],
    ["", "b"],
    // Blank lines take no rows, so "b" cannot start sheet 1 again.
    ["a", "b"],
  ];
  for (const pages of cases) {
    const { store, meta } = await pagedNote([sheet([400, 300]), sheet([500, 500])]);
    const before = await snapshot(store);
    const { saved, backup } = recordingBackup();
    assert.equal(await migrateToFlowingNote(store, NOTE, meta, pages, oneRow, backup, noCommit), null, pages.join(" | "));
    assert.equal(saved.length, 0);
    assert.deepEqual(await snapshot(store), before);
  }
});
