/**
 * Moving a flowing ink note back to paged: every stroke stays where it was on
 * its sheet, stored as version 1 again; the text is cut at the sheets'
 * breaks; repeated figure lines of one image keep the last; a failed save
 * puts every chunk back byte for byte; a paged note is left alone.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { INK_PACK_TOLERANCE, decodeInkChunk, decodeInkFlowChunk, encodeInkChunk, pageFromChunk, type InkNoteMeta, type InkPage } from "@weaveforge/core";

import { MemoryInkChunkStore, loadInkPages } from "../application/parts-1";
import { migrateToFlowingNote } from "../ui/ink-flowing-migrate";
import { migrateFlowingToPaged } from "../ui/ink-paged-migrate";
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

/** A flowing note made the way the app made them: paged, then moved. */
async function flowingNote(pages: InkPage[], textPages: string[]) {
  const store = new MemoryInkChunkStore();
  const pageOrder: string[] = [];
  for (const page of pages) {
    const id = testChunkId();
    await store.write(NOTE, id, await encodeInkChunk(page));
    pageOrder.push(id);
  }
  const meta: InkNoteMeta = { ...typedCore().defaultInkNoteMeta(), pages: pages.length, pageOrder };
  const text = await migrateToFlowingNote(store, NOTE, meta, textPages, oneRow, async () => {}, async () => {});
  assert.ok(text, "made flowing");
  return { store, meta, text };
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

async function isFlowChunk(bytes: Uint8Array): Promise<boolean> {
  try {
    await decodeInkFlowChunk(bytes);
    return true;
  } catch {
    return false;
  }
}

test("a flowing note goes back to paged with every stroke on its sheet, stored as version 1", async () => {
  const strokes = [[400, 300, 420, 310], [500, 1500], [600, 2000, 610, 2010]];
  const { store, meta, text } = await flowingNote(strokes.map((points) => sheet(points)), ["alpha", "", ""]);
  const { saved, backup } = recordingBackup();
  const commits: { meta: InkNoteMeta; textPages: string[] }[] = [];
  const out = await migrateFlowingToPaged(store, NOTE, meta, text, oneRow, backup, async (next, textPages) => {
    commits.push({ meta: next, textPages });
  });
  assert.ok(out, "moved");
  assert.equal(saved.length, 1, "backed up once, before writing");
  assert.equal(commits.length, 1);
  assert.equal(out.meta.pages, 3);
  assert.equal(out.meta.pageOrder.length, 3);
  assert.equal(out.textPages.length, 3);
  assert.equal(out.textPages[0]!.trim(), "alpha");
  const loaded = await loadInkPages(store, NOTE, out.meta);
  for (const [k, points] of strokes.entries()) {
    const chunk = loaded[k]!.chunk!;
    assert.equal(await isFlowChunk(chunk), false, `sheet ${k} is version 1`);
    const got = pageFromChunk(await decodeInkChunk(chunk)).strokes.map((s) => s.points);
    assert.equal(got.length, 1, `sheet ${k} has its stroke`);
    assert.ok(near(got[0]!, points), `sheet ${k}: ${got[0]} vs ${points}`);
  }
});

test("repeated figure lines of one image keep the last, on the first page, even with spaces and brackets in the path", async () => {
  const src = "vault:notes/Untitled (2).note.md/f.webp";
  const body = [
    `![figure x=611 y=12 w=1050 h=594](${src})`,
    `![figure x=612 y=30 w=1050 h=594](${src})`,
    "alpha",
    `![figure x=614 y=61 w=1050 h=594](${src})`,
    "![figure x=1 y=2 w=3 h=4](vault:other.png)",
  ].join("\n");
  const { store, meta, text } = await flowingNote([sheet([400, 300]), sheet([500, 500])], [body, ""]);
  const out = await migrateFlowingToPaged(store, NOTE, meta, text, oneRow, recordingBackup().backup, noCommit);
  assert.ok(out);
  const figures = out.textPages[0]!.split("\n").filter((line) => line.startsWith("![figure"));
  assert.deepEqual(figures, [`![figure x=614 y=61 w=1050 h=594](${src})`, "![figure x=1 y=2 w=3 h=4](vault:other.png)"]);
  assert.ok(out.textPages[0]!.includes("alpha"));
  assert.ok(out.textPages.slice(1).every((page) => !page.includes("![figure")));
});

test("a save that fails puts every chunk back byte for byte", async () => {
  const { store, meta, text } = await flowingNote([sheet([400, 300]), sheet([500, 500])], ["alpha", ""]);
  const before = await snapshot(store);
  const failing = async () => {
    throw new Error("disk full");
  };
  assert.equal(await migrateFlowingToPaged(store, NOTE, meta, text, oneRow, recordingBackup().backup, failing), null);
  assert.deepEqual(await snapshot(store), before);
});

test("a backup that fails writes nothing", async () => {
  const { store, meta, text } = await flowingNote([sheet([400, 300]), sheet([500, 500])], ["alpha", ""]);
  const before = await snapshot(store);
  const failing = async () => {
    throw new Error("no room");
  };
  assert.equal(await migrateFlowingToPaged(store, NOTE, meta, text, oneRow, failing, noCommit), null);
  assert.deepEqual(await snapshot(store), before);
});

test("a paged note, and a second run, are left alone", async () => {
  const { store, meta, text } = await flowingNote([sheet([400, 300]), sheet([500, 500])], ["alpha", ""]);
  const out = await migrateFlowingToPaged(store, NOTE, meta, text, oneRow, recordingBackup().backup, noCommit);
  assert.ok(out);
  const after = await snapshot(store);
  const { saved, backup } = recordingBackup();
  assert.equal(await migrateFlowingToPaged(store, NOTE, out.meta, out.textPages, oneRow, backup, noCommit), null);
  assert.equal(await migrateFlowingToPaged(store, NOTE, out.meta, [out.textPages[0]!], oneRow, backup, noCommit), null);
  assert.equal(saved.length, 0);
  assert.deepEqual(await snapshot(store), after);
});
