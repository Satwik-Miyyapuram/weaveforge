/**
 * The canvas board's layer over the ink: its cards take the pointer only when
 * the select or Text tool is in hand, so the pen inks anywhere by default.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { InkBoardLayer, boardCentre, type InkBoardView } from "../ui/ink-board-layer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function classOf(view: Partial<InkBoardView>): string {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(
        InkBoardLayer,
        { view: { scale: 1, pointer: false, boxTool: false, leaveBoxTool() {}, ...view } },
        createElement("span", { className: "ink-board-item" }),
      ),
    );
  });
  return renderer.root.findByProps({ "data-ink-board": true }).props.className as string;
}

test("with a pen in hand the layer is plain, so ink goes under the cards", () => {
  assert.equal(classOf({}), "ink-board-layer");
});

test("the select tool lets the cards take the pointer", () => {
  assert.equal(classOf({ pointer: true }), "ink-board-layer is-pointer");
});

test("the Text tool lets the whole layer take the pointer, to drag out a box", () => {
  assert.equal(classOf({ boxTool: true }), "ink-board-layer is-box-tool");
});

test("the board opens scrolled to its middle", () => {
  assert.deepEqual(boardCentre({ scrollWidth: 10_000, scrollHeight: 8_000, clientWidth: 1_000, clientHeight: 800 }), {
    left: 4_500,
    top: 3_600,
  });
});

test("a board smaller than the pane stays at its start", () => {
  assert.deepEqual(boardCentre({ scrollWidth: 500, scrollHeight: 500, clientWidth: 1_000, clientHeight: 800 }), {
    left: 0,
    top: 0,
  });
});
