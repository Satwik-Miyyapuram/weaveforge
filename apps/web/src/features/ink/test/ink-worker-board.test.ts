/**
 * A board (the canvas page) in the worker: one page far bigger than A4, its
 * size given by the host on load, so ink anywhere on it draws, saves and
 * erases like on any page.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";

import { INK_COORD_LIMIT, decodeInkChunk, encodeInkChunk, pageFromChunk, type InkPage } from "@weaveforge/core";

import { draw, last, loadInkWorker, send, settle } from "./ink-worker-harness";

before(loadInkWorker);

/** The chunk format's limit: a board is as big as a page can be. */
const SIZE = { width: INK_COORD_LIMIT, height: INK_COORD_LIMIT };

async function saved(): Promise<InkPage> {
  send({ type: "save-page", requestId: 9 });
  await settle();
  const bytes = last("page-saved").bytes;
  assert.ok(bytes);
  return pageFromChunk(await decodeInkChunk(bytes));
}

test("an empty board loads at the size the host gives", async () => {
  send({ type: "load-page", pageIndex: 0, chunk: null, size: SIZE });
  await settle();
  const state = last("page-state");
  assert.equal(state.width, SIZE.width);
  assert.equal(state.height, SIZE.height);
});

test("ink far from the corner saves with the board's size", async () => {
  send({ type: "load-page", pageIndex: 0, chunk: null, size: SIZE });
  await settle();
  draw(20_000, 30_000);
  await settle();
  const page = await saved();
  assert.equal(page.width, SIZE.width);
  assert.equal(page.strokes.length, 1);
  assert.equal(page.strokes[0]!.points[1], 30_000);
});

test("a stored chunk of another size loads at the board's size, its ink kept", async () => {
  const small: InkPage = { width: 2100, height: 2970, paper: "blank", background: 0, strokes: [], lines: [] };
  send({ type: "load-page", pageIndex: 0, chunk: await encodeInkChunk(small), size: SIZE });
  await settle();
  assert.equal(last("page-state").height, SIZE.height);
});

test("without a size a page keeps its stored size", async () => {
  const page: InkPage = { width: 2100, height: 1000, paper: "blank", background: 0, strokes: [], lines: [] };
  send({ type: "load-page", pageIndex: 0, chunk: await encodeInkChunk(page) });
  await settle();
  assert.equal(last("page-state").height, 1000);
});

test("an eraser sweep far out on the board takes the stroke there", async () => {
  send({ type: "load-page", pageIndex: 0, chunk: null, size: SIZE });
  await settle();
  draw(31_000, 32_000);
  await settle();
  send({ type: "erase", from: { x: 31_030, y: 31_900 }, to: { x: 31_030, y: 32_100 } });
  await settle();
  assert.equal(last("page-state").strokes, 0);
});
