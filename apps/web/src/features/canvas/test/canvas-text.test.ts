/**
 * A canvas note's record (words, tags, links) reads the words on the board, not
 * the JSON around them: a node's `"color":"#ff0000"` or a stroke's colour is not a tag.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { readyCore } from "@/lib/rust-core";
import { canvasText } from "../application/canvas-doc";

const board = JSON.stringify({
  nodes: [
    { id: "a", type: "text", x: 0, y: 0, width: 100, height: 50, text: "Idea #method see [[Paper A]]", color: "#ff0000" },
    { id: "b", type: "file", x: 0, y: 0, width: 100, height: 50, file: "notes/x.note.md", color: "#3b5b8c" },
    { id: "c", type: "text", x: 0, y: 0, width: 100, height: 50, text: "second box" },
  ],
  edges: [{ id: "e", fromNode: "a", toNode: "c", color: "#c0392b" }],
  wfInk: [{ id: "s", x: 0, y: 0, w: 2, c: "#3b5b8c", t: "pen", p: [0, 0] }],
});

test("only the text nodes' words are the canvas's text", () => {
  assert.equal(canvasText(board), "Idea #method see [[Paper A]]\n\nsecond box");
});

test("colours in the canvas JSON are not tags", () => {
  assert.deepEqual(readyCore().extractHashtags(canvasText(board)), ["method"]);
});

test("a blank or broken body has no text", () => {
  assert.equal(canvasText(""), "");
  assert.equal(canvasText("{not json"), "");
  assert.equal(canvasText("[1,2]"), "");
});
