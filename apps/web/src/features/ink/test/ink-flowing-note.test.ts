/**
 * A flowing note through its chunk store (plan `ink-flowing-a4.md` §3.4):
 * version 2 chunks load as the sheets the host draws on, ink follows the
 * text it was written beside, and anything not yet flowing stays paged.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import {
  INK_A4_HEIGHT,
  decodeInkChunk,
  decodeInkFlowChunk,
  encodeInkChunk,
  inkNoteLayout,
  pageFromChunk,
  type InkPage,
} from "@weaveforge/core";

import { MemoryInkChunkStore } from "../application/parts-1";
import { mergeSheets } from "../application/ink-flowing-surface";
import {
  flowingNoteText,
  flowingSheetChunk,
  flowingSheetsFromSave,
  loadFlowingNote,
  readOnlyInkChunks,
} from "../ui/ink-flowing-note";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";
import { testChunkId } from "./test-chunk-id";

before(loadTestCore);

const NOTE = "01HZZZZZZZZZZZZZZZZZZZZZZZ";
const oneRow = () => 1;

function sheet(points: number[]): InkPage {
  return {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [
      { points, pressures: points.filter((_, i) => i % 2 === 0).map(() => 128), width: 20, tool: "pen", colour: "blue", t0: 0, shape: "none", lineIndex: 0 },
    ],
    lines: [],
  };
}

function meta(pageOrder: string[] = []) {
  return { ...typedCore().defaultInkNoteMeta(), pageOrder };
}

async function strokesOf(bytes: Uint8Array | null): Promise<(readonly number[])[]> {
  return bytes ? pageFromChunk(await decodeInkChunk(bytes)).strokes.map((s) => s.points) : [];
}

/** Store `page` as sheet 0 of a note whose text is `text`, as the host's save does. */
async function storeSheet(store: MemoryInkChunkStore, text: string, page: InkPage): Promise<string> {
  const loaded = await loadFlowingNote(store, NOTE, meta(), [text], oneRow);
  assert.ok(loaded);
  const id = loaded.pages[0]!.chunkId;
  const bytes = await flowingSheetChunk(await encodeInkChunk(page), 0, loaded.layout);
  assert.ok(bytes);
  await store.write(NOTE, id, bytes);
  return id;
}

test("a new note lays out flowing: one blank sheet, nothing written", async () => {
  const store = new MemoryInkChunkStore();
  const loaded = await loadFlowingNote(store, NOTE, meta(), [""], oneRow);
  assert.ok(loaded);
  assert.equal(loaded.pages.length, 1);
  assert.equal(loaded.pages[0]!.chunk, null);
  assert.deepEqual(loaded.layout.sheets, [""]);
  assert.deepEqual(await store.list(NOTE), []);
});

test("a saved sheet stores as version 2 and its ink follows text added above", async () => {
  const store = new MemoryInkChunkStore();
  // Blank lines take no rows: "b" starts at 120 + 72 = 192; the stroke sits 16 below its top.
  const id = await storeSheet(store, "a\n\nb", sheet([400, 208]));
  const stored = await decodeInkFlowChunk((await store.read(NOTE, id))!);
  assert.deepEqual(stored.section.strokeBlocks, [1]);
  const loaded = await loadFlowingNote(store, NOTE, meta([id]), ["x\n\na\n\nb"], oneRow);
  assert.ok(loaded);
  assert.equal(loaded.pages[0]!.chunkId, id);
  assert.deepEqual(await strokesOf(loaded.pages[0]!.chunk), [[400, 280]]);
});

test("ink saved beside figure lines the old build kept as text stays where it was drawn", async () => {
  // Older builds missed figure lines whose path holds spaces or brackets,
  // so their anchors count those lines as blocks; dropping them must not move ink.
  const store = new MemoryInkChunkStore();
  const old = "a\n\n![figure x=0 y=0 w=10 h=10](vault:Untitled (2).note.md/f.png)\n\nb";
  const layout = inkNoteLayout(old, old.split("\n").map(oneRow), 72, INK_A4_HEIGHT, 120, 150);
  assert.equal(layout.blocks[2]!.top, 264);
  const id = testChunkId();
  await store.write(NOTE, id, (await flowingSheetChunk(await encodeInkChunk(sheet([400, 280])), 0, layout))!);
  const loaded = await loadFlowingNote(store, NOTE, meta([id]), [old], oneRow);
  assert.ok(loaded);
  assert.deepEqual(await strokesOf(loaded.pages[0]!.chunk), [[400, 280]]);
  // Stored again against the text as it is now, so the next load needs no guess.
  const again = await loadFlowingNote(store, NOTE, meta([id]), ["a\n\nb"], oneRow);
  assert.deepEqual(await strokesOf(again!.pages[0]!.chunk), [[400, 280]]);
});

test("ink whose block moved to the next sheet is stored on that sheet's chunk", async () => {
  const store = new MemoryInkChunkStore();
  const id = await storeSheet(store, "a\n\nb", sheet([400, 208]));
  // "a" now fills 37 rows: "b" no longer fits on sheet 0.
  const rows = (line: string) => (line === "a" ? 37 : 1);
  const loaded = await loadFlowingNote(store, NOTE, meta([id]), ["a\n\nb"], rows);
  assert.ok(loaded);
  assert.deepEqual(loaded.layout.sheets, ["a\n", "b"]);
  assert.equal(loaded.pages.length, 2);
  assert.deepEqual(await strokesOf(loaded.pages[0]!.chunk), []);
  assert.deepEqual(await strokesOf(loaded.pages[1]!.chunk), [[400, 136]]);
  // On disk too, so the next save of either sheet cannot duplicate the stroke.
  assert.equal(await store.read(NOTE, id), null);
  const moved = await decodeInkFlowChunk((await store.read(NOTE, loaded.pages[1]!.chunkId))!);
  assert.deepEqual(moved.section.strokeBlocks, [1]);
});

test("a load through a read-only store shows moved ink and writes nothing", async () => {
  const store = new MemoryInkChunkStore();
  const id = await storeSheet(store, "a\n\nb", sheet([400, 208]));
  const before = await store.read(NOTE, id);
  const rows = (line: string) => (line === "a" ? 37 : 1);
  const loaded = await loadFlowingNote(readOnlyInkChunks(store), NOTE, meta([id]), ["a\n\nb"], rows);
  assert.ok(loaded);
  assert.deepEqual(await strokesOf(loaded.pages[1]!.chunk), [[400, 136]]);
  assert.deepEqual(await store.read(NOTE, id), before);
  assert.deepEqual(await store.list(NOTE), [id]);
});

test("a blank sheet stores nothing", async () => {
  const loaded = await loadFlowingNote(new MemoryInkChunkStore(), NOTE, meta(), ["a"], oneRow);
  assert.ok(loaded);
  const blank = { ...sheet([]), strokes: [] };
  assert.equal(await flowingSheetChunk(await encodeInkChunk(blank), 0, loaded.layout), null);
  assert.equal(await flowingSheetChunk(null, 0, loaded.layout), null);
});

test("a note with version 1 chunks, page markers or a page background stays paged", async () => {
  const store = new MemoryInkChunkStore();
  const id = testChunkId();
  await store.write(NOTE, id, await encodeInkChunk(sheet([10, 10])));
  assert.equal(await loadFlowingNote(store, NOTE, meta([id]), ["a"], oneRow), null);
  const empty = new MemoryInkChunkStore();
  assert.equal(await loadFlowingNote(empty, NOTE, meta(), ["a", "b"], oneRow), null);
  const background = "![page background](vault:p/scan.png)\nnotes";
  assert.equal(await loadFlowingNote(empty, NOTE, meta(), [background], oneRow), null);
});

test("text a sheet added is kept after the note's text, never as a page", () => {
  assert.deepEqual(flowingNoteText(["# T\n\nbody"]), ["# T\n\nbody"]);
  // Recognition on sheet 2 wrote slot 2, leaving slot 1 a hole.
  const texts = ["# T"];
  texts[2] = "recognised";
  assert.deepEqual(flowingNoteText(texts), ["# T\n\nrecognised"]);
  assert.deepEqual(flowingNoteText([]), [""]);
});

test("ink drawn across the seam stays where it was drawn after a reload", async () => {
  const store = new MemoryInkChunkStore();
  // 40 one-row paragraphs: sheet 0 ends with "l36", whose top is 120 + 36 * 72 = 2712.
  const text = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n\n");
  const first = await loadFlowingNote(store, NOTE, meta(), [text], oneRow);
  assert.ok(first);
  // One stroke cut at the seam: down sheet 0's bottom margin, on into sheet 1's top.
  const pieces = [sheet([400, 2730, 400, 2970]), sheet([400, 0, 400, 200])];
  for (const [k, page] of pieces.entries()) {
    const bytes = await flowingSheetChunk(await encodeInkChunk(page), k, first.layout);
    assert.ok(bytes);
    await store.write(NOTE, first.pages[k]!.chunkId, bytes);
  }
  const ids = first.pages.map((p) => p.chunkId);
  const loaded = await loadFlowingNote(store, NOTE, meta(ids), [text], oneRow);
  assert.ok(loaded);
  assert.deepEqual(loaded.layout.blocks, first.layout.blocks);
  assert.deepEqual(await strokesOf(loaded.pages[0]!.chunk), [[400, 2730, 400, 2970]]);
  assert.deepEqual(await strokesOf(loaded.pages[1]!.chunk), [[400, 0, 400, 200]]);
});

test("one whole stroke across the seam stays on the sheet it started on, past its bottom, after a reload", async () => {
  const store = new MemoryInkChunkStore();
  const text = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n\n");
  const first = await loadFlowingNote(store, NOTE, meta(), [text], oneRow);
  assert.ok(first);
  // The pen went on past sheet 0's bottom (2970) without a lift.
  const bytes = await flowingSheetChunk(await encodeInkChunk(sheet([400, 2730, 400, 3170])), 0, first.layout);
  assert.ok(bytes);
  await store.write(NOTE, first.pages[0]!.chunkId, bytes);
  const ids = first.pages.map((p) => p.chunkId);
  const loaded = await loadFlowingNote(store, NOTE, meta(ids), [text], oneRow);
  assert.ok(loaded);
  assert.deepEqual(await strokesOf(loaded.pages[0]!.chunk), [[400, 2730, 400, 3170]]);
  assert.deepEqual(await strokesOf(loaded.pages[1]!.chunk), []);
});

test("the merged page's save cuts into sheets; an empty sheet is null", async () => {
  const merged = mergeSheets([sheet([400, 100, 400, 200]), { ...sheet([]), strokes: [] }, sheet([10, 50])], 2970);
  const sheets = await flowingSheetsFromSave(await encodeInkChunk(merged), 3);
  assert.equal(sheets.length, 3);
  assert.deepEqual(await strokesOf(sheets[0]!), [[400, 100, 400, 200]]);
  assert.equal(sheets[1], null);
  assert.deepEqual(await strokesOf(sheets[2]!), [[10, 50]]);
});

test("a cleared merged page saves every sheet empty", async () => {
  assert.deepEqual(await flowingSheetsFromSave(null, 2), [null, null]);
});

test("ink written on the one surface across seams is the same surface after save and reload", async () => {
  const store = new MemoryInkChunkStore();
  const text = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n\n");
  const first = await loadFlowingNote(store, NOTE, meta(), [text], oneRow);
  assert.ok(first);
  // Merged page units: a stroke from sheet 0 over the seam, one on sheet 1, one past the last sheet.
  const drawn = [
    [400, 2730, 400, 3170],
    [500, 2970 + 300, 600, 2970 + 400],
    [700, 2 * 2970 + 50],
  ];
  const merged = { ...sheet([]), height: 2 * 2970, strokes: drawn.map((points) => sheet(points).strokes[0]!) };
  const sheets = await flowingSheetsFromSave(await encodeInkChunk(merged), first.pages.length);
  for (const [k, bytes] of sheets.entries()) {
    const stored = await flowingSheetChunk(bytes, k, first.layout);
    if (stored) await store.write(NOTE, first.pages[k]!.chunkId, stored);
  }
  const ids = first.pages.map((p) => p.chunkId);
  const loaded = await loadFlowingNote(store, NOTE, meta(ids), [text], oneRow);
  assert.ok(loaded);
  const pages = await Promise.all(
    loaded.pages.map(async (p) => (p.chunk ? pageFromChunk(await decodeInkChunk(p.chunk)) : { ...sheet([]), strokes: [] })),
  );
  const back = mergeSheets(pages, 2970).strokes.map((s) => s.points);
  assert.deepEqual(back, drawn);
});
