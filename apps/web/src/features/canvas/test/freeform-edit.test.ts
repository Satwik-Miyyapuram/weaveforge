import { test } from "node:test";
import assert from "node:assert/strict";

import type { CanvasFile } from "../application/canvas-doc";
import {
  addStroke,
  copyItems,
  idsInRect,
  itemBoxes,
  moveItems,
  pasteItems,
  patchNode,
  removeItems,
  strokesOf,
} from "../application/freeform-edit";
import type { InkStroke } from "../application/freeform-ink";

const stroke: InkStroke = { id: "s1", x: 10, y: 10, w: 2, c: "#000000", t: "pen", p: [0, 0], r: [255] };

function sample(): CanvasFile {
  return {
    nodes: [
      { id: "a", type: "text", x: 0, y: 0, width: 100, height: 40, text: "a" },
      { id: "b", type: "text", x: 200, y: 0, width: 100, height: 40, text: "b" },
    ],
    edges: [{ id: "e", fromNode: "a", toNode: "b" }],
    plugin: { keep: true },
  };
}

test("moving rounds node positions, moves strokes, and leaves other fields alone", () => {
  const file: CanvasFile = { ...sample(), wfInk: [stroke] };
  const moved = moveItems(file, new Set(["a", "s1"]), 5.4, -2);
  assert.deepEqual(moved.nodes[0], { id: "a", type: "text", x: 5, y: -2, width: 100, height: 40, text: "a" });
  assert.equal(moved.nodes[1]?.x, 200);
  assert.equal(strokesOf(moved)[0]?.x, 15.4);
  assert.equal(strokesOf(moved)[0]?.y, 8);
  assert.deepEqual(moved.plugin, { keep: true });
  assert.equal(file.nodes[0]?.x, 0, "the input is not changed");
});

test("patching one node changes only its fields", () => {
  const next = patchNode(sample(), "b", { text: "changed" });
  assert.equal(next.nodes[1]?.text, "changed");
  assert.equal(next.nodes[1]?.x, 200);
  assert.equal(next.nodes[0]?.text, "a");
});

test("removing a node also removes the edges that end at it", () => {
  const next = removeItems(sample(), new Set(["b"]));
  assert.equal(next.nodes.length, 1);
  assert.deepEqual(next.edges, []);
});

test("removing strokes leaves no wfInk field when none remain", () => {
  const file: CanvasFile = { ...sample(), wfInk: [stroke] };
  const next = removeItems(file, new Set(["s1"]));
  assert.equal("wfInk" in next, false);
  assert.equal(next.nodes.length, 2);
});

test("adding a stroke appends it to wfInk", () => {
  const once = addStroke(sample(), stroke);
  const twice = addStroke(once, { ...stroke, id: "s2" });
  assert.deepEqual(strokesOf(twice).map((s) => s.id), ["s1", "s2"]);
});

test("edits keep the wfInk items they cannot read, instead of dropping them", () => {
  const later = { id: "v2", kind: "shape" };
  const file = { ...sample(), wfInk: [later, stroke] } as unknown as CanvasFile;
  assert.deepEqual(addStroke(file, { ...stroke, id: "s2" }).wfInk, [later, stroke, { ...stroke, id: "s2" }]);
  assert.deepEqual(moveItems(file, new Set(["s1"]), 1, 1).wfInk?.[0], later);
  assert.deepEqual(removeItems(file, new Set(["s1"])).wfInk, [later]);
});

test("a wfInk value that is not a list survives edits", () => {
  const file = { ...sample(), wfInk: { future: true } } as unknown as CanvasFile;
  assert.deepEqual(removeItems(file, new Set(["a"])).wfInk, { future: true });
  assert.deepEqual(moveItems(file, new Set(["a"]), 1, 1).wfInk, { future: true });
});

test("every card and stroke has a page box; a stroke's box takes in its pen width", () => {
  const line: InkStroke = { id: "s2", x: 10, y: 20, w: 4, c: "#000000", t: "pen", p: [0, 0, 300, 100], r: [255, 255] };
  const boxes = itemBoxes({ ...sample(), wfInk: [line] });
  assert.deepEqual(boxes.map((b) => b.id), ["a", "b", "s2"]);
  assert.deepEqual(boxes[2], { id: "s2", x: 8, y: 18, width: 34, height: 14 });
});

test("a marquee picks only what lies wholly inside it, whichever way it was dragged", () => {
  const file: CanvasFile = { ...sample(), wfInk: [stroke] };
  assert.deepEqual(idsInRect(file, { x: -10, y: -10, width: 130, height: 60 }), ["a", "s1"]);
  assert.deepEqual(idsInRect(file, { x: 120, y: 50, width: -130, height: -60 }), ["a", "s1"], "dragged up and left");
  assert.deepEqual(idsInRect(file, { x: 50, y: -10, width: 200, height: 60 }), [], "half a card is not picked");
});

test("copying keeps the picked cards and strokes, and only edges with both ends picked", () => {
  const file: CanvasFile = { ...sample(), wfInk: [stroke] };
  const clip = copyItems(file, new Set(["a", "s1"]));
  assert.deepEqual(clip.nodes.map((n) => n.id), ["a"]);
  assert.deepEqual(clip.edges, [], "a to b loses its far end");
  assert.deepEqual(strokesOf(clip).map((s) => s.id), ["s1"]);
  assert.deepEqual(copyItems(file, new Set(["a", "b"])).edges.map((e) => e.id), ["e"]);
  assert.equal(clip.plugin, undefined, "page-level fields stay behind");
});

test("pasting adds offset copies with fresh ids and rewires their edges", () => {
  const file: CanvasFile = { ...sample(), wfInk: [stroke] };
  const clip = copyItems(file, new Set(["a", "b", "s1"]));
  let n = 0;
  const { file: next, ids } = pasteItems(file, clip, 24, 24, () => `n${++n}`);
  assert.deepEqual(ids, ["n1", "n2", "n4"], "cards then strokes; the edge id is not selected");
  assert.equal(next.nodes.length, 4);
  assert.deepEqual(next.nodes[2], { id: "n1", type: "text", x: 24, y: 24, width: 100, height: 40, text: "a" });
  assert.deepEqual(next.edges[1], { id: "n3", fromNode: "n1", toNode: "n2" });
  const pasted = strokesOf(next)[1]!;
  assert.equal(pasted.id, "n4");
  assert.equal(pasted.x, 34);
  assert.equal(pasted.y, 34);
  assert.deepEqual(next.plugin, { keep: true });
  assert.equal(file.nodes.length, 2, "the input is not changed");
});

test("pasting an empty clip changes nothing", () => {
  const file = sample();
  const result = pasteItems(file, { nodes: [], edges: [] }, 24, 24);
  assert.equal(result.file, file);
  assert.deepEqual(result.ids, []);
});
