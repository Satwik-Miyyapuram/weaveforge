/**
 * pageViewport places a page the way pdf.js's PageViewport did, so the text
 * layer, link boxes and highlights land where they did before PDFium drew
 * every page. Expected numbers are pdf.js 4's for the same box.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { pageViewport } from "../pdf-viewport";

const box: [number, number, number, number] = [0, 0, 200, 100];

test("rotation 0: y flips, the box scales", () => {
  const v = pageViewport(box, { scale: 2, rotation: 0 });
  assert.deepEqual(v.transform, [2, 0, 0, -2, 0, 200]);
  assert.equal(v.width, 400);
  assert.equal(v.height, 200);
  assert.equal(v.scale, 2);
  assert.equal(v.rotation, 0);
  assert.deepEqual(v.viewBox, box);
});

test("quarter turns swap width and height and turn clockwise", () => {
  const r90 = pageViewport(box, { scale: 1, rotation: 90 });
  assert.deepEqual(r90.transform, [0, 1, 1, 0, 0, 0]);
  assert.deepEqual([r90.width, r90.height], [100, 200]);
  const r180 = pageViewport(box, { scale: 1, rotation: 180 });
  assert.deepEqual(r180.transform, [-1, 0, 0, 1, 200, 0]);
  assert.deepEqual([r180.width, r180.height], [200, 100]);
  const r270 = pageViewport(box, { scale: 1, rotation: 270 });
  assert.deepEqual(r270.transform, [0, -1, -1, 0, 100, 200]);
  assert.deepEqual([r270.width, r270.height], [100, 200]);
});

test("a negative or full-turn rotation reads as its quarter turn", () => {
  assert.deepEqual(pageViewport(box, { scale: 1, rotation: -90 }).transform, [0, -1, -1, 0, 100, 200]);
  assert.deepEqual(pageViewport(box, { scale: 1, rotation: 450 }).transform, [0, 1, 1, 0, 0, 0]);
});

test("a box off the origin puts its top-left corner at 0, 0", () => {
  const v = pageViewport([10, 20, 110, 70], { scale: 1, rotation: 0 });
  assert.deepEqual(v.transform, [1, 0, 0, -1, -10, 70]);
  assert.deepEqual(v.convertToViewportPoint(10, 70), [0, 0]);
});

test("convertToViewportRectangle maps both corners", () => {
  const v = pageViewport(box, { scale: 2, rotation: 0 });
  assert.deepEqual(v.convertToViewportRectangle([10, 20, 30, 40]), [20, 160, 60, 120]);
});
