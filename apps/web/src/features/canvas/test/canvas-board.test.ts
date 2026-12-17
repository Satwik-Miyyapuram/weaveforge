/**
 * A canvas is an ink board: cards keep their JSON Canvas pixels, the board
 * measures in 0.1 mm, and old `wfInk` strokes move once into the board's chunk.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { INK_COORD_LIMIT, decodeInkChunk, encodeInkChunk, pageFromChunk, type InkPage } from "@weaveforge/core";
import { loadTestCore } from "@/lib/test/load-test-core";
import { MemoryInkChunkStore } from "@/features/ink/application/parts-1";

import { BOARD_ORIGIN, BOARD_SIZE, BOARD_UNITS_PER_PX, boardPageTransform, boardStroke, canvasPointAt, dragBox, migrateCanvasInk, settlingChunks, toBoard } from "../application/canvas-board";
import type { CanvasFile } from "../application/canvas-doc";
import type { InkStroke as CanvasStroke } from "../application/freeform-ink";

before(loadTestCore);

const PATH = "thesis/Plan.canvas";

const wf = (over: Partial<CanvasStroke> = {}): CanvasStroke => ({
  id: "s1",
  x: 10,
  y: -20,
  w: 3,
  c: "#3b5b8c",
  t: "pen",
  p: [0, 0, 100, 50],
  r: [255, 128],
  ...over,
});

async function boardOf(store: MemoryInkChunkStore): Promise<InkPage[]> {
  const ids = (await store.list(PATH)) ?? [];
  return Promise.all(ids.map(async (id) => pageFromChunk(await decodeInkChunk((await store.read(PATH, id))!))));
}

test("the board is as big as a chunk can hold, the canvas origin at its centre", () => {
  assert.equal(BOARD_SIZE, INK_COORD_LIMIT);
  assert.equal(toBoard(0), BOARD_ORIGIN);
  assert.equal(toBoard(-100), BOARD_ORIGIN - 100 * BOARD_UNITS_PER_PX);
  assert.ok(toBoard(5000) < BOARD_SIZE && toBoard(-5000) > 0, "a 5000 px canvas fits either way");
});

test("a wfInk stroke becomes a board stroke at the same place, width and colour", () => {
  const s = boardStroke(wf());
  assert.deepEqual(s.points, [toBoard(10), toBoard(-20), toBoard(20), toBoard(-15)]);
  assert.deepEqual(s.pressures, [255, 128]);
  assert.equal(s.width, 3 * BOARD_UNITS_PER_PX);
  assert.equal(s.tool, "pen");
  assert.equal(s.colour, "accent");
  assert.equal(s.shape, "none");
  assert.equal(s.lineIndex, -1);
});

test("a highlighter stays a highlighter; an unknown colour reads as text; no pressures means none", () => {
  const s = boardStroke(wf({ t: "highlighter", c: "#123456", r: undefined }));
  assert.equal(s.tool, "highlighter");
  assert.equal(s.colour, "text");
  assert.deepEqual(s.pressures, []);
  assert.equal(boardStroke(wf({ c: "#FFD400" })).colour, "yellow", "hex case does not matter");
});

test("points off the board are clamped onto it, never dropped", () => {
  const s = boardStroke(wf({ x: 100_000, y: -100_000, p: [0, 0] }));
  assert.deepEqual(s.points, [BOARD_SIZE, 0]);
});

test("a canvas without ink migrates nothing and writes nothing", async () => {
  const store = new MemoryInkChunkStore();
  const file: CanvasFile = { nodes: [], edges: [] };
  assert.equal(await migrateCanvasInk(store, PATH, file), null);
  assert.deepEqual((await store.list(PATH)) ?? [], []);
});

test("wfInk moves into a new board chunk and leaves the file", async () => {
  const store = new MemoryInkChunkStore();
  const file: CanvasFile = { nodes: [{ id: "n", type: "text", x: 0, y: 0, width: 1, height: 1 }], edges: [], wfInk: [wf(), wf({ id: "s2" })] };
  const next = await migrateCanvasInk(store, PATH, file);
  assert.ok(next);
  assert.equal(next.wfInk, undefined);
  assert.deepEqual(next.nodes, file.nodes);
  const pages = await boardOf(store);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.width, BOARD_SIZE);
  assert.equal(pages[0]!.strokes.length, 2);
});

test("migrated ink joins the board's ink already there", async () => {
  const store = new MemoryInkChunkStore();
  const page: InkPage = { width: BOARD_SIZE, height: BOARD_SIZE, paper: "blank", background: 0, strokes: [boardStroke(wf())], lines: [] };
  await store.write(PATH, "c1", await encodeInkChunk(page));
  await migrateCanvasInk(store, PATH, { nodes: [], edges: [], wfInk: [wf({ id: "s9" })] });
  const pages = await boardOf(store);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.strokes.length, 2);
});

test("unreadable wfInk entries stay in the file; only good strokes move", async () => {
  const store = new MemoryInkChunkStore();
  const next = await migrateCanvasInk(store, PATH, { nodes: [], edges: [], wfInk: [wf(), { broken: true }] });
  assert.deepEqual(next?.wfInk, [{ broken: true }]);
  assert.equal((await boardOf(store))[0]!.strokes.length, 1);
});

test("cards are drawn where the board draws the same canvas point", () => {
  const scale = 0.25;
  assert.equal(boardPageTransform(scale), `translate(${BOARD_ORIGIN * scale}px, ${BOARD_ORIGIN * scale}px) scale(${BOARD_UNITS_PER_PX * scale})`);
  // A card at canvas (100, -40) sits at board unit toBoard(100) times scale from the board's corner.
  const rect = { left: 7, top: 11 };
  const client = { x: rect.left + toBoard(100) * scale, y: rect.top + toBoard(-40) * scale };
  assert.deepEqual(canvasPointAt(client, rect, scale), { x: 100, y: -40 });
});

test("a Text tool drag makes a box of the dragged size whichever way it goes; a click makes none", () => {
  assert.deepEqual(dragBox({ x: 300, y: 200 }, { x: 100, y: 120 }), { x: 100, y: 120, width: 200, height: 80 });
  assert.equal(dragBox({ x: 0, y: 0 }, { x: 5, y: 3 }), null);
  assert.deepEqual(dragBox({ x: 0, y: 0 }, { x: 200, y: 4 }), { x: 0, y: 0, width: 200, height: 40 }, "a thin drag keeps a usable height");
});

test("a settling store waits for every write in flight, failed ones too", async () => {
  const inner = new MemoryInkChunkStore();
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  const store = settlingChunks({ ...inner, list: inner.list.bind(inner), read: inner.read.bind(inner), remove: async () => Promise.reject(new Error("gone")), write: () => slow });
  void store.write(PATH, "c1", new Uint8Array());
  void store.remove(PATH, "c1").catch(() => {});
  let done = false;
  const settled = store.settled().then(() => (done = true));
  await Promise.resolve();
  assert.equal(done, false);
  release();
  await settled;
  assert.equal(done, true);
});
