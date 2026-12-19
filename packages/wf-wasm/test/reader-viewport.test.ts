import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  clampPage,
  clampScale,
  clampZoomFactor,
  computeFitPageScale,
  computeFitWidthScale,
  initialReaderViewport,
  nextRotation,
  resolveViewportScale,
  visualPageSize,
  zoomIn,
  zoomOut,
} from "../src/index.js";
import { READER_MAX_SCALE, READER_MIN_SCALE } from "../src/index.js";
import { initSync } from "../src/index.js";

// Boundary smoke checks; the viewport edge cases live in the wf-core reader tests.
const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

test("scale clamps and zoom steps stay within the reader's limits", () => {
  assert.equal(clampScale(NaN), 1);
  assert.equal(clampScale(99), READER_MAX_SCALE);
  assert.equal(zoomIn(1), 1.25);
  assert.equal(zoomOut(READER_MIN_SCALE), READER_MIN_SCALE);
  assert.equal(clampZoomFactor(10, 2), READER_MAX_SCALE / 2);
  assert.equal(clampZoomFactor(2, 0), 1);
});

test("fit scales use the rotated page and the tighter axis", () => {
  const page = { width: 600, height: 800 };
  assert.deepEqual(visualPageSize(page, 90), { width: 800, height: 600 });
  assert.equal(computeFitWidthScale(page, { width: 824, height: 900 }, 90, 24), 1);
  assert.equal(computeFitPageScale(page, { width: 1224, height: 224 }, 0, 24), 0.25);
  const container = { width: 624, height: 824 };
  assert.equal(resolveViewportScale({ scale: 2, fit: "width", rotation: 0 }, page, container), 1);
  assert.equal(resolveViewportScale({ scale: 2, fit: "custom", rotation: 0 }, page, container), 2);
});

test("rotation wraps, pages clamp 1-based, initial state fits width", () => {
  assert.equal(nextRotation(270), 0);
  assert.equal(nextRotation(0, -90), 270);
  assert.equal(clampPage(1.6, 10), 2);
  assert.equal(clampPage(NaN, 10), 1);
  const state = initialReaderViewport(3);
  assert.deepEqual([state.fit, state.rotation, state.page, state.scale], ["width", 0, 3, 1]);
});
