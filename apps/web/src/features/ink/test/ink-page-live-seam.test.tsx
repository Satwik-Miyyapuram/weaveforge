/**
 * The live sheet covers the static copy of its page, seam included, so it
 * draws its own seam: on the paper, under the live canvas.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createElement, createRef } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { InkPage } from "../ui/ink-page";
import type { InkPageProps } from "../ui/ink-page-props";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { window?: unknown }).window ??= { requestAnimationFrame: () => 0, cancelAnimationFrame() {} };

function mount(pageIndex: number, seamless = false) {
  const props: InkPageProps = {
    pageIndex,
    pageSize: { width: 1000, height: 1400 },
    scale: 0.5,
    paper: "blank",
    tool: "pen",
    project: (x, y) => ({ x, y }),
    penHandlers: { onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {} },
    canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
    sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
    view: { width: 1000, height: 1400 },
    onErase: () => {},
    penOnly: true,
    penSeen: true,
    seamless,
  };
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(createElement(InkPage, props));
  });
  return renderer;
}

const seams = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => node.type === "div" && String(node.props.className).startsWith("ink-page-break"));

test("the live sheet of a later page draws its seam, as wide as the sheet", () => {
  const renderer = mount(2);
  const [seam] = seams(renderer);
  assert.ok(seam, "no seam on the live sheet");
  assert.equal(seam.parent?.parent?.props.className, "ink-sheet paper-blank");
  assert.equal(seam.props.style.width, "500px");
  assert.equal(seam.findByType("span").props.children, "Page 3");
});

test("the first page has no seam", () => {
  assert.equal(seams(mount(0)).length, 0);
});

test("a one-sheet note's live sheet draws its seam as a helper line over the ink", () => {
  const [seam] = seams(mount(2, true));
  assert.ok(seam, "no helper line on the live sheet");
  assert.equal(seam.props.className, "ink-page-break is-overlay");
});
