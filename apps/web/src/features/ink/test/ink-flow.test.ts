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
  decodeInkFlowChunk,
  encodeInkFlowChunk,
  inkChunksFromSheets,
  inkSheetsFromChunks,
  decodeInkChunk,
  decodeInkChunkBody,
  encodeInkFlowChunkBody,
  inkAnchorAt,
  inkAnchorPage,
  inkBlockFingerprint,
  inkBlockInkBottoms,
  inkColumnBlocks,
  inkMarkdownBlocks,
  inkMergeSheets,
  inkNoteLayout,
  inkSplitColumn,
  inkMatchBlocks,
  inkPaginate,
  inkPlaceAnchor,
  inkPlacePage,
  inkReanchor,
  inkReanchorSection,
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

test("a flow chunk keeps quarter-unit points through the file", async () => {
  const page: InkPage = {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [
      { points: [10.25, 20.5, 15.75, 18.25], pressures: [128, 128], width: 20, tool: "pen", colour: "blue", t0: 7, shape: "none", lineIndex: 0 },
    ],
    lines: [],
  };
  const section = { strokeBlocks: [1], blockHashes: [11, 22] };
  // Byte 22 of the body holds the coordinate shift: 2 = quarter units.
  assert.equal(encodeInkFlowChunkBody(page, section)[22], 2);
  const back = await decodeInkFlowChunk(await encodeInkFlowChunk(page, section));
  assert.deepEqual(back.page.strokes[0]!.points, [10.25, 20.5, 15.75, 18.25]);
});

test("a page anchored to its blocks follows text inserted above, and round-trips", () => {
  const page: InkPage = {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [
      { points: [400, 200, 410, 600], pressures: [128, 128], width: 20, tool: "pen", colour: "blue", t0: 0, shape: "none", lineIndex: 0 },
    ],
    lines: [],
  };
  const { page: relative, section } = inkAnchorPage(page, blocks, [1, 2]);
  assert.deepEqual(section, { strokeBlocks: [1], blockHashes: [1, 2] });
  assert.deepEqual(relative.strokes[0]!.points, [250, 8, 260, 408]);
  assert.deepEqual(inkPlacePage(relative, section.strokeBlocks, blocks), page);
  const grown = blocks.map((b, i) => (i === 1 ? { ...b, top: b.top + 72 } : b));
  assert.deepEqual(inkPlacePage(relative, section.strokeBlocks, grown).strokes[0]!.points, [400, 272, 410, 672]);
});

test("a stored section follows its blocks to their new places", () => {
  const stored = { strokeBlocks: [0, 1, 2, null], blockHashes: [10, 20, 30] };
  assert.deepEqual(inkReanchorSection(stored, [20, 10]), { strokeBlocks: [1, 0, 0, null], blockHashes: [20, 10] });
});

test("a note's text splits into its markdown blocks", () => {
  assert.deepEqual(inkMarkdownBlocks("# Title\nbody line\nmore\n\n- one\n- two\n\n```\na\n\nb\n```"), [
    "# Title",
    "body line\nmore",
    "- one",
    "- two",
    "```\na\n\nb\n```",
  ]);
  assert.deepEqual(inkMarkdownBlocks("  \n"), []);
});

test("blocks take their tops from the sheet breaks, and ink deepens a block", () => {
  const pageBlocks = [1000, 1000, 1000].map((height) => ({ height, inkBottom: 0, lineBottoms: [] }));
  const breaks = inkPaginate(pageBlocks, INK_A4_HEIGHT - 240);
  const laid = inkColumnBlocks(pageBlocks, breaks, INK_A4_HEIGHT, 120, 150);
  assert.deepEqual(laid.map((b) => b.top), [120, 1120, INK_A4_HEIGHT + 120]);
  const page: InkPage = {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [
      { points: [0, 10, 0, 300], pressures: [128, 128], width: 20, tool: "pen", colour: "blue", t0: 0, shape: "none", lineIndex: 0 },
      { points: [0, 900], pressures: [128], width: 20, tool: "pen", colour: "blue", t0: 0, shape: "none", lineIndex: 0 },
    ],
    lines: [],
  };
  assert.deepEqual(inkBlockInkBottoms(page, [1, null], 3), [0, 300, 0]);
});

test("a column splits into sheets by each stroke's first point and merges back", () => {
  const pen = (points: number[]) => ({
    points,
    pressures: points.filter((_, i) => i % 2 === 0).map(() => 128),
    width: 20,
    tool: "pen" as const,
    colour: "blue" as const,
    t0: 0,
    shape: "none" as const,
    lineIndex: 0,
  });
  const column: InkPage = {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [pen([10, 100]), pen([10, INK_A4_HEIGHT + 50])],
    lines: [],
  };
  const sheets = inkSplitColumn(column, INK_A4_HEIGHT, 3);
  assert.equal(sheets.length, 3);
  assert.deepEqual(sheets[1]!.strokes[0]!.points, [10, 50]);
  assert.deepEqual(inkMergeSheets(sheets, INK_A4_HEIGHT), column);
});

test("sheets store as version 2 chunks and come back where their blocks are now", async () => {
  const pen = (points: number[]) => ({
    points,
    pressures: points.filter((_, i) => i % 2 === 0).map(() => 128),
    width: 20,
    tool: "pen" as const,
    colour: "blue" as const,
    t0: 0,
    shape: "none" as const,
    lineIndex: 0,
  });
  const sheet = (strokes: ReturnType<typeof pen>[]): InkPage => ({
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes,
    lines: [],
  });
  const laid = [...blocks, { left: 150, top: INK_A4_HEIGHT + 120, height: 72 }];
  const sheets = [sheet([pen([400, 200, 410, 260])]), sheet([pen([500, 150])])];
  const stored = inkChunksFromSheets(sheets, laid, [1, 2, 3], INK_A4_HEIGHT);
  assert.deepEqual(stored.map((s) => s.section.strokeBlocks), [[1], [2]]);
  const files = await Promise.all(stored.map((s) => encodeInkFlowChunk(s.page, s.section)));
  // A version 1 reader refuses the file rather than misreading it.
  await assert.rejects(decodeInkChunk(files[0]!));
  const back = await Promise.all(files.map((file) => decodeInkFlowChunk(file)));
  assert.deepEqual(back, stored);
  assert.deepEqual(inkSheetsFromChunks(back, [1, 2, 3], laid, INK_A4_HEIGHT, 2), sheets);
  // Text added above pushed block 3 down 100.
  const pushed = laid.map((b, i) => (i === 2 ? { ...b, top: b.top + 100 } : b));
  assert.deepEqual(inkSheetsFromChunks(back, [1, 2, 3], pushed, INK_A4_HEIGHT, 2)[1]!.strokes[0]!.points, [500, 250]);
});

test("a note lays out as sheets whose text breaks where its blocks do", () => {
  const laid = inkNoteLayout("a\n\nb\n\nc", [19, 1, 19, 1, 20], 72, INK_A4_HEIGHT, 120, 150);
  assert.deepEqual(
    laid.blocks.map((b) => b.top),
    [120, INK_A4_HEIGHT + 120, 2 * INK_A4_HEIGHT + 120],
  );
  assert.deepEqual(laid.hashes, ["a", "b", "c"].map(inkBlockFingerprint));
  assert.deepEqual(laid.sheets, ["a\n", "b\n", "c"]);
  assert.deepEqual(inkNoteLayout("", [], 72, INK_A4_HEIGHT, 120, 150).sheets, [""]);
});
