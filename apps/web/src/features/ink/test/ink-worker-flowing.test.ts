/**
 * A flowing note in the worker: its sheets load as one tall page, so a
 * stroke or an eraser sweep crosses a seam like any other line, and the page
 * still reports one sheet's height for the host's layout.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";

import { decodeInkChunk, encodeInkChunk, pageFromChunk, type InkPage } from "@weaveforge/core";

import { INK_SAMPLE_STRIDE } from "../application/capture-protocol";
import { splitSheets } from "../application/ink-flowing-surface";
import { draw, fresh, last, loadInkWorker, send, settle, stroke } from "./ink-worker-harness";

before(loadInkWorker);

const H = 2970;

/** A sheet with one horizontal stroke at `y`. */
async function sheetAt(y: number): Promise<Uint8Array> {
  fresh();
  draw(100, y);
  send({ type: "save-page", requestId: 1 });
  await settle();
  return last("page-saved").bytes!;
}

/** One vertical stroke from `y0` down to `y1` at x = 500. */
function vertical(y0: number, y1: number): void {
  const count = 6;
  const samples = new Float32Array(count * INK_SAMPLE_STRIDE);
  for (let i = 0; i < count; i += 1) {
    samples[i * INK_SAMPLE_STRIDE] = 500;
    samples[i * INK_SAMPLE_STRIDE + 1] = y0 + ((y1 - y0) * i) / (count - 1);
    samples[i * INK_SAMPLE_STRIDE + 2] = 0.5;
    samples[i * INK_SAMPLE_STRIDE + 3] = i;
  }
  stroke(samples, count);
}

async function saved(): Promise<InkPage> {
  send({ type: "save-page", requestId: 2 });
  await settle();
  const bytes = last("page-saved").bytes;
  assert.ok(bytes);
  return pageFromChunk(await decodeInkChunk(bytes));
}

const ys = (page: InkPage) => page.strokes.map((s) => s.points[1]);

test("a flowing note's sheets load as one page, each sheet its height further down", async () => {
  const first = await sheetAt(50);
  const second = await sheetAt(60);
  send({ type: "load-page", pageIndex: 0, chunk: null, sheets: [first, null, second], sheetHeight: H });
  await settle();
  const state = last("page-state");
  assert.equal(state.strokes, 2);
  // The host lays the sheets out; the worker reports one sheet.
  assert.equal(state.height, H);
  assert.deepEqual(ys(await saved()), [50, 2 * H + 60]);
});

test("one eraser sweep across a seam takes ink on both sheets", async () => {
  const first = await sheetAt(H - 20);
  const second = await sheetAt(20);
  send({ type: "load-page", pageIndex: 0, chunk: null, sheets: [first, second], sheetHeight: H });
  await settle();
  send({ type: "erase", from: { x: 130, y: H - 60 }, to: { x: 130, y: H + 60 } });
  assert.deepEqual(last("erased").indices, [0, 1]);
  assert.equal(last("page-state").strokes, 0);
});

test("a stroke across a seam saves whole, on the sheet it started on", async () => {
  send({ type: "load-page", pageIndex: 0, chunk: null, sheets: [null, null], sheetHeight: H });
  await settle();
  vertical(H - 100, H + 100);
  const [top, bottom] = splitSheets(await saved(), H, 2);
  assert.equal(top!.strokes.length, 1);
  const points = top!.strokes[0]!.points;
  assert.equal(points[1], H - 100);
  assert.equal(points[points.length - 1], H + 100);
  assert.equal(bottom!.strokes.length, 0);
});

test("a paged load after a flowing one reports the page's own height again", async () => {
  send({ type: "load-page", pageIndex: 0, chunk: null, sheets: [null, null], sheetHeight: H });
  await settle();
  const page: InkPage = { width: 2100, height: 1000, paper: "blank", background: 0, strokes: [], lines: [] };
  send({ type: "load-page", pageIndex: 0, chunk: await encodeInkChunk(page) });
  await settle();
  assert.equal(last("page-state").height, 1000);
});

test("undo and redo take a seam stroke off and back on as one stroke", async () => {
  send({ type: "load-page", pageIndex: 0, chunk: null, sheets: [null, null], sheetHeight: H });
  await settle();
  vertical(H - 100, H + 100);
  await settle();
  assert.equal(last("page-state").strokes, 1);
  send({ type: "undo" });
  await settle();
  assert.equal(last("page-state").strokes, 0);
  send({ type: "redo" });
  await settle();
  assert.equal(last("page-state").strokes, 1);
  const [top] = splitSheets(await saved(), H, 2);
  assert.equal(top!.strokes[0]!.points[1], H - 100);
});
