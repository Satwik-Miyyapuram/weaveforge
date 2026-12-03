/**
 * Flowing ink notes through the Rust core (plan `ink-flowing-a4.md`): the
 * anchors, block matching and page breaks the layout and print share, and the
 * version 2 chunk that stores each stroke's block.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  INK_A4_HEIGHT,
  checkInkFlowChunkBody,
  decodeInkChunkBody,
  encodeInkFlowChunkBody,
  inkAnchorAt,
  inkBlockFingerprint,
  inkMatchBlocks,
  inkPaginate,
  inkPlaceAnchor,
  inkReanchor,
  pageFromChunkBytes,
  type InkFlowBlock,
  type InkPage,
} from "@weaveforge/core";

const blocks: InkFlowBlock[] = [
  { left: 150, top: 120, height: 72 },
  { left: 150, top: 192, height: 144 },
];

test("a stroke beside a block moves with it", () => {
  const anchor = inkAnchorAt(400, 200, blocks);
  assert.deepEqual(anchor, { block: 1, dx: 250, dy: 8 });
  const moved = blocks.map((b, i) => (i === 1 ? { ...b, top: b.top + 72 } : b));
  assert.deepEqual(inkPlaceAnchor(anchor, moved), [400, 272]);
});

test("ink above the first block hangs from the note's start", () => {
  assert.deepEqual(inkAnchorAt(30, 50, blocks), { block: null, dx: 30, dy: 50 });
  assert.deepEqual(inkPlaceAnchor({ block: null, dx: 30, dy: 50 }, blocks), [30, 50]);
});

test("fingerprints ignore whitespace and match moved and edited blocks", () => {
  assert.equal(inkBlockFingerprint("a  b\n c"), inkBlockFingerprint("a b c"));
  const [a, b, c] = ["one", "two", "three"].map(inkBlockFingerprint);
  // b moved before a; c was edited.
  assert.deepEqual(inkMatchBlocks([a!, b!, c!], [b!, a!, inkBlockFingerprint("three!")]), [1, 0, 2]);
});

test("ink of a deleted block keeps its place on the previous block", () => {
  const anchors = [{ block: 1, dx: 10, dy: 5 }];
  assert.deepEqual(inkReanchor(anchors, [0, null], blocks), [{ block: 0, dx: 10, dy: 77 }]);
});

test("paginate breaks between blocks and gives an empty note one sheet", () => {
  assert.deepEqual(inkPaginate([], INK_A4_HEIGHT), [{ block: 0, line: 0 }]);
  const tall = { height: 2000, inkBottom: 0, lineBottoms: [] };
  assert.deepEqual(inkPaginate([tall, tall], INK_A4_HEIGHT), [
    { block: 0, line: 0 },
    { block: 1, line: 0 },
  ]);
});

test("a version 2 body keeps the strokes and their blocks; version 1 does not read it", () => {
  const page: InkPage = {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [
      { points: [10, 20, 15, 18], pressures: [128, 128], width: 20, tool: "pen", colour: "blue", t0: 7, shape: "none", lineIndex: 0 },
    ],
    lines: [],
  };
  const section = { strokeBlocks: [1], blockHashes: [11, 22] };
  const body = encodeInkFlowChunkBody(page, section);
  const { baseLength, section: back } = checkInkFlowChunkBody(body);
  assert.deepEqual(back, section);
  assert.deepEqual(pageFromChunkBytes(body.subarray(0, baseLength)).strokes, page.strokes);
  assert.throws(() => decodeInkChunkBody(body));
});
