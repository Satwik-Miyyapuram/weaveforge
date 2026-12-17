/**
 * Measuring a page's links used to lay out the whole page's text in a throwaway
 * layer: tens of thousands of spans and rectangle reads per paper, all garbage
 * the renderer's heap kept committed after the reader closed. Only the runs
 * near a link box are laid out now; every other run is skipped by geometry
 * before any DOM exists.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { linkCandidateItems, multiplyTransform, textRunPlacement } from "../pdf-text-layer";

// A 600pt-tall page at scale 1: PDF y grows up, the viewport's grows down.
const viewport = {
  transform: [1, 0, 0, -1, 0, 600],
  convertToViewportRectangle: ([x1, y1, x2, y2]: readonly number[]): [number, number, number, number] => [
    x1!, 600 - y1!, x2!, 600 - y2!,
  ],
};
const run = (str: string, x: number, y: number, width: number, size = 10) => ({
  str, hasEOL: false, transform: [size, 0, 0, size, x, y], width, height: size,
});
const link = (rect: [number, number, number, number]) => ({ rect, url: "https://example.org" });

test("only runs that reach a link box are kept, by their index", () => {
  const items = [
    run("Intro text far above", 50, 500, 150),
    run("see [12]", 50, 300, 40),
    run("body far below", 50, 100, 90),
  ];
  assert.deepEqual(linkCandidateItems(items, viewport, [link([80, 298, 92, 310])]), [1]);
});

test("a run whose start is left of the link but whose glyphs reach it is kept", () => {
  const items = [run("a long line that runs into the link", 50, 300, 300)];
  assert.deepEqual(linkCandidateItems(items, viewport, [link([320, 298, 340, 310])]), [0]);
});

test("blank runs and links without a target select nothing", () => {
  const items = [run("   ", 80, 300, 10), run("[3]", 80, 300, 12)];
  assert.deepEqual(linkCandidateItems(items, viewport, [{ rect: [80, 298, 92, 310] }]), []);
  assert.deepEqual(linkCandidateItems(items, viewport, [link([80, 298, 92, 310])]), [1]);
});

// A run's span sits one ascent above its baseline origin, as pdf.js's
// TextLayer placed it; y points down from the page box's top-left corner.
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("an upright run's span starts one ascent above its baseline", () => {
  const place = textRunPlacement({ transform: [12, 0, 0, 12, 60, 500] }, [0, 0, 600, 800], 0.75);
  close(place.left, 60);
  close(place.top, 800 - 500 - 12 * 0.75);
  close(place.fontHeight, 12);
  close(place.angle, 0);
});

test("the page box's origin is subtracted, so a cropped page places runs from its corner", () => {
  const place = textRunPlacement({ transform: [10, 0, 0, 10, 110, 300] }, [100, 100, 300, 400], 0.8);
  close(place.left, 10);
  close(place.top, 400 - 300 - 8);
});

test("a run reading up the page turns a quarter anticlockwise, its ascent off to the left", () => {
  // Up the page: along (0, 10), across (-10, 0).
  const place = textRunPlacement({ transform: [0, 10, -10, 0, 100, 200] }, [0, 0, 400, 400], 0.8);
  close(place.angle, -Math.PI / 2);
  close(place.fontHeight, 10);
  close(place.left, 100 - 8);
  close(place.top, 200);
});

test("multiplyTransform applies the item transform first, then the viewport's", () => {
  // A 10pt run at (72, 700) through a scale-2 viewport that flips y on a 792pt page.
  const viewport = [2, 0, 0, -2, 0, 1584];
  assert.deepEqual(multiplyTransform(viewport, [10, 0, 0, 10, 72, 700]), [20, 0, 0, -20, 144, 184]);
  // Rotated a quarter turn: the run's x axis becomes the page's y axis.
  assert.deepEqual(multiplyTransform([1, 0, 0, 1, 5, 7], [0, 1, -1, 0, 3, 4]), [0, 1, -1, 0, 8, 11]);
});
