/**
 * The static page canvas keeps to the ink backing budget: a page under the live
 * page holds no pixels, and a page too big for the budget (a canvas board) is
 * drawn at a lower pixel ratio instead of asking the GPU for gigabytes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { typedCore } from "@/lib/rust-core";
import { INK_MAX_BACKING_DIMENSION, INK_MAX_BACKING_PIXELS } from "../render/parts-1";
import { InkPageCanvas } from "../ui/ink-page-canvas";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakePath2D {
  constructor(public d?: string) {}
}
globalThis.Path2D = FakePath2D as unknown as typeof Path2D;

function fakeCanvas() {
  let fills = 0;
  const ctx = {
    fillStyle: "",
    globalAlpha: 1,
    setTransform: () => {},
    clearRect: () => {},
    save: () => {},
    restore: () => {},
    scale: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    closePath: () => {},
    stroke: () => {},
    fill: () => {
      fills += 1;
    },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  return { canvas, fills: () => fills };
}

function render(props: Parameters<typeof InkPageCanvas>[0]) {
  const fake = fakeCanvas();
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(InkPageCanvas, props), {
      createNodeMock: (el) => (el.type === "canvas" ? fake.canvas : null),
    });
  });
  return { ...fake, tree };
}

const stroke = () => typedCore().makeInkStroke({ points: [100, 200, 300, 400], pressures: [], width: 5 });

test("a page under the live page holds no backing pixels, and draws again once uncovered", () => {
  const props = { strokes: [stroke()], pageSize: { width: 2100, height: 2970 }, scale: 0.5 };
  const page = render({ ...props, covered: true });
  assert.equal(page.canvas.width * page.canvas.height, 0);
  assert.equal(page.fills(), 0);

  act(() => page.tree.update(createElement(InkPageCanvas, { ...props, covered: false })));
  assert.equal(page.canvas.width, Math.round(2100 * 0.5));
  assert.equal(page.fills(), 1);

  act(() => page.tree.update(createElement(InkPageCanvas, { ...props, covered: true })));
  assert.equal(page.canvas.width * page.canvas.height, 0, "covering a drawn page frees its pixels");
});

test("a page within the budget keeps the display's pixel ratio", () => {
  const page = render({ strokes: [stroke()], pageSize: { width: 2100, height: 2970 }, scale: 1 });
  assert.equal(page.canvas.width, 2100);
  assert.equal(page.canvas.height, 2970);
});

test("a board-sized page is drawn within the backing budget, not at full size", () => {
  const page = render({ strokes: [stroke()], pageSize: { width: 32767, height: 32767 }, scale: 0.5 });
  assert.ok(page.canvas.width > 0, "still drawn");
  assert.ok(page.canvas.width * page.canvas.height <= INK_MAX_BACKING_PIXELS);
  assert.ok(page.canvas.width <= INK_MAX_BACKING_DIMENSION && page.canvas.height <= INK_MAX_BACKING_DIMENSION);
  assert.equal(page.fills(), 1);
});
