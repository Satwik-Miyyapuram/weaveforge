/**
 * Ink chunk smoke tests: the TS wrappers over the Rust container. Edge cases
 * (layout, limits, corrupt tables) are covered by the wf-core tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import {
  chunkStrokePoints,
  decodeInkChunk,
  decodeInkChunkBody,
  encodeInkChunk,
  encodeInkChunkBody,
  identityInkChunkCodec,
  inflateInkChunk,
  INK_CHUNK_HEADER_BYTES,
  INK_CHUNK_MAGIC,
  inkChunkBodySize,
  type InkChunkCodec,
  InkChunkError,
  pageFromChunk,
  readInkChunkHeader,
} from "../../src/ink/parts-1.js";
import {
  decodeInkFlowChunk,
  encodeInkFlowChunk,
  inkAnchorPage,
  inkBlockFingerprint,
  inkMatchBlocks,
  inkNoteLayout,
  inkReanchorSection,
} from "../../src/ink/flow.js";
import { INK_PAPERS, type InkPage } from "../../src/ink/parts-2.js";
import { rust } from "../../src/shared/rust.js";

/** Brotli at quality 5, the knee §4.3 pins. */
const brotliQ5: InkChunkCodec = {
  id: "brotli-q5",
  compress: (bytes) =>
    Promise.resolve(
      new Uint8Array(brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })),
    ),
  decompress: (bytes) => Promise.resolve(new Uint8Array(brotliDecompressSync(bytes))),
};

const PAGE_W = 2100; // 0.1 mm units, A4
const PAGE_H = 2970;

/** 2 000 smooth strokes: big enough to cross the raw threshold and compress. */
function densePage(): InkPage {
  const strokes = [];
  for (let s = 0; s < 2_000; s++) {
    const coords: number[] = [];
    const pressures: number[] = [];
    for (let i = 0; i < 60; i++) {
      coords.push(100 + i * 4, 100 + (s % 100) * 28 + Math.round(Math.sin(i / 5) * 10));
      pressures.push(150);
    }
    strokes.push(rust().makeInkStroke({ points: coords, pressures, width: 6, t0: s * 120 }));
  }
  return { width: PAGE_W, height: PAGE_H, paper: "dotted", background: 0, strokes, lines: [] };
}

/** A small page with every field populated, for the round-trip tests. */
function smallPage(): InkPage {
  return {
    width: PAGE_W,
    height: PAGE_H,
    paper: "ruled",
    background: 3,
    strokes: [
      rust().makeInkStroke({
        points: [10, 20, 40, 25, 90, 60],
        pressures: [0, 128, 255],
        width: 6,
        tool: "pen",
        colour: "accent",
        t0: 1_500,
        lineIndex: 0,
      }),
      rust().makeInkStroke({
        points: [200, 300, 260, 360, 200, 420],
        pressures: [10, 90, 250],
        width: 10,
        tool: "shape",
        colour: "danger",
        t0: 3_000,
        shape: "rect",
        lineIndex: -1,
      }),
    ],
    lines: [{ strokeStart: 0, strokeCount: 1, yMin: 20, yMax: 60, text: "β ≤ 16 → collapse", confidence: 1 }],
  };
}

test("a page round-trips through the container byte for byte", () => {
  const page = smallPage();
  const body = encodeInkChunkBody(page);
  const back = pageFromChunk(decodeInkChunkBody(body));
  assert.deepEqual(Buffer.from(encodeInkChunkBody(back)), Buffer.from(body));
  assert.equal(back.paper, "ruled");
  assert.equal(back.strokes[1]!.shape, "rect");
  assert.equal(back.lines[0]!.text, "β ≤ 16 → collapse");
  assert.deepEqual(INK_PAPERS.slice(0, 3), ["blank", "dotted", "ruled"]);
});

test("chunkStrokePoints reads one stroke back as absolute positions", () => {
  const view = decodeInkChunkBody(encodeInkChunkBody(smallPage()));
  const stroke = chunkStrokePoints(view, 1);
  assert.deepEqual(Array.from(stroke.points), [200, 300, 260, 360, 200, 420]);
  assert.deepEqual(Array.from(stroke.pressures), [10, 90, 250]);
});

test("a corrupt or truncated chunk is refused, not read past its end", () => {
  const body = encodeInkChunkBody(smallPage());
  const framed = new Uint8Array(INK_CHUNK_HEADER_BYTES + body.length);
  framed.set(new TextEncoder().encode(INK_CHUNK_MAGIC), 0);
  new DataView(framed.buffer).setUint16(4, 1, true);
  new DataView(framed.buffer).setUint32(8, body.length, true);
  new DataView(framed.buffer).setUint32(12, body.length, true);
  framed.set(body, INK_CHUNK_HEADER_BYTES);
  assert.doesNotThrow(() => readInkChunkHeader(framed));
  assert.throws(() => readInkChunkHeader(framed.subarray(0, framed.length - 4)), InkChunkError);
  assert.throws(() => decodeInkChunkBody(body.subarray(0, body.length - 1)), /its tables say/);
});

test("a small page is stored raw, a dense one compressed, and both decode", async () => {
  const small = await encodeInkChunk(smallPage(), brotliQ5);
  assert.equal(readInkChunkHeader(small).compressed, false);
  assert.ok(inkChunkBodySize(smallPage()) < rust().inkChunkRawThreshold());

  const dense = await encodeInkChunk(densePage(), brotliQ5);
  assert.equal(readInkChunkHeader(dense).compressed, true);
  const decoded = await decodeInkChunk(dense, brotliQ5);
  assert.equal(decoded.strokeCount, 2_000);
  assert.equal(decoded.pointCount, 120_000);
});

test("a note's chunks are budgeted against the 8 MB a sidecar may take", () => {
  assert.equal(rust().fitsInkNoteBudget([52_000, 40_000]), true);
  assert.equal(rust().fitsInkNoteBudget([4 * 1024 * 1024, 4 * 1024 * 1024 + 1]), false);
});

test("inflateInkChunk yields the body decodeInkChunk parses, and rejects a short one", async () => {
  const raw = await encodeInkChunk(smallPage(), identityInkChunkCodec);
  const { body } = await inflateInkChunk(raw, identityInkChunkCodec);
  assert.equal(decodeInkChunkBody(body).strokeCount, 2);

  const compressed = await encodeInkChunk(densePage(), brotliQ5);
  const short: InkChunkCodec = { ...brotliQ5, decompress: async (b) => (await brotliQ5.decompress(b)).subarray(1) };
  await assert.rejects(inflateInkChunk(compressed, short), InkChunkError);
});

test("encodeInkFlowChunk / decodeInkFlowChunk share chunk framing and flow helpers accept typed arrays", async () => {
  const page = smallPage();
  const h0 = inkBlockFingerprint("intro paragraph");
  const h1 = inkBlockFingerprint("second paragraph");
  const hashes = new Uint32Array([h0, h1]);
  const blocks = [
    { left: 0, top: 0, height: 100 },
    { left: 0, top: 120, height: 100 },
  ];

  assert.deepEqual(inkMatchBlocks(hashes, new Uint32Array([h1, h0])), [1, 0]);
  const anchored = inkAnchorPage(page, blocks, hashes);
  const reanchored = inkReanchorSection(anchored.section, new Uint32Array([h1, h0]));
  assert.equal(reanchored.blockHashes.length, 2);

  const layout = inkNoteLayout("alpha\n\nbeta", new Float64Array([1, 1, 1]), 50, 2970, 100, 100);
  assert.equal(layout.blocks.length, 2);

  const flowRaw = await encodeInkFlowChunk(anchored.page, anchored.section, brotliQ5);
  const decodedRaw = await decodeInkFlowChunk(flowRaw, brotliQ5);
  assert.equal(decodedRaw.page.strokes.length, page.strokes.length);
  assert.deepEqual(decodedRaw.section.blockHashes, anchored.section.blockHashes);

  const dense = densePage();
  const denseSection = { strokeBlocks: dense.strokes.map(() => 0), blockHashes: [h0] };
  const flowCompressed = await encodeInkFlowChunk(dense, denseSection, brotliQ5);
  const decodedCompressed = await decodeInkFlowChunk(flowCompressed, brotliQ5);
  assert.equal(decodedCompressed.page.strokes.length, dense.strokes.length);

  const short: InkChunkCodec = { ...brotliQ5, decompress: async (b) => (await brotliQ5.decompress(b)).subarray(1) };
  await assert.rejects(decodeInkFlowChunk(flowCompressed, short), InkChunkError);
});
