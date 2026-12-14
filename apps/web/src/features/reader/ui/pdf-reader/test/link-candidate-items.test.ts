/**
 * Measuring a page's links used to lay out the whole page's text in a throwaway
 * layer: tens of thousands of spans and rectangle reads per paper, all garbage
 * the renderer's heap kept committed after the reader closed. Only the runs
 * near a link box are laid out now; every other run is skipped by geometry
 * before any DOM exists.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { linkCandidateItems } from "../pdf-text-layer";

// A 600pt-tall page at scale 1: PDF y grows up, the viewport's grows down.
const viewport = {
  transform: [1, 0, 0, -1, 0, 600],
  convertToViewportRectangle: ([x1, y1, x2, y2]: number[]) => [x1!, 600 - y1!, x2!, 600 - y2!],
};
const run = (str: string, x: number, y: number, width: number, size = 10) => ({
  str, hasEOL: false, transform: [size, 0, 0, size, x, y], width, height: size,
});
const link = (rect: [number, number, number, number]) => ({ rect, url: "https://example.org" });

test("only runs that reach a link box are kept, by their index among the text runs", () => {
  const items = [
    run("Intro text far above", 50, 500, 150),
    run("see [12]", 50, 300, 40),
    run("body far below", 50, 100, 90),
  ];
  const content = { items: [{ type: "beginMarkedContent" }, ...items, { type: "endMarkedContent" }] };
  assert.deepEqual(linkCandidateItems(content, viewport, [link([80, 298, 92, 310])]), [1]);
});

test("a run whose start is left of the link but whose glyphs reach it is kept", () => {
  const items = [run("a long line that runs into the link", 50, 300, 300)];
  assert.deepEqual(linkCandidateItems({ items }, viewport, [link([320, 298, 340, 310])]), [0]);
});

test("blank runs and links without a target select nothing", () => {
  const items = [run("   ", 80, 300, 10), run("[3]", 80, 300, 12)];
  assert.deepEqual(linkCandidateItems({ items }, viewport, [{ rect: [80, 298, 92, 310] }]), []);
  assert.deepEqual(linkCandidateItems({ items }, viewport, [link([80, 298, 92, 310])]), [1]);
});
