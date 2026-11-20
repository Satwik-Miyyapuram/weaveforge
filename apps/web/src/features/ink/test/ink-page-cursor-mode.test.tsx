/**
 * Cursor mode on a notes page: the pen points and picks figures, never inks.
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
// The lasso overlay paints once a frame; no frames run here.
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;
(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame ??= () => {};

function pointer(pointerType: string, x: number, y: number) {
  return {
    pointerId: 7,
    pointerType,
    button: 0,
    buttons: 1,
    pressure: 0.5,
    clientX: x,
    clientY: y,
    altKey: false,
    shiftKey: false,
    timeStamp: 1_000,
    nativeEvent: { width: 1, height: 1 },
    currentTarget: { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false },
    preventDefault() {},
    stopPropagation() {},
  } as unknown as React.PointerEvent<HTMLCanvasElement>;
}

function mount(extra: Partial<InkPageProps>) {
  const calls = { down: 0, up: 0 };
  const activated: (number | null)[] = [];
  const moved: number[] = [];
  const lassos: (readonly number[])[] = [];
  const shifts: [number, number][] = [];
  const menus: { x: number; y: number }[] = [];
  const props: InkPageProps = {
    pageIndex: 0,
    pageSize: { width: 1000, height: 1400 },
    scale: 1,
    paper: "blank",
    tool: "pen",
    project: (x, y) => ({ x, y }),
    penHandlers: {
      onPointerDown: () => void calls.down++,
      onPointerMove: () => {},
      onPointerUp: () => void calls.up++,
      onPointerCancel: () => {},
    },
    canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
    sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
    view: { width: 1000, height: 1400 },
    onErase: () => {},
    penOnly: true,
    penSeen: true,
    figures: [{ x: 100, y: 100, w: 200, h: 100 } as never],
    onFigureChange: (index) => void moved.push(index),
    onFigureActivate: (index) => void activated.push(index),
    onLasso: (path) => void lassos.push(path),
    onMoveSelection: (dx, dy) => void shifts.push([dx, dy]),
    onSelectionMenu: (at) => void menus.push({ x: at.clientX, y: at.clientY }),
    ...extra,
  };
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(createElement(InkPage, props));
  });
  const canvas = renderer.root.findByType("canvas");
  return { canvas, calls, activated, moved, lassos, shifts, menus };
}

/** Down at the first point, through the middle ones, up at the last. */
function gesture(canvas: { props: Record<string, (e: unknown) => void> }, type: string, points: [number, number][]) {
  const [first, ...rest] = points;
  act(() => canvas.props.onPointerDown!(pointer(type, first![0], first![1])));
  for (const [x, y] of rest) act(() => canvas.props.onPointerMove!(pointer(type, x, y)));
  const [lx, ly] = points[points.length - 1]!;
  act(() => canvas.props.onPointerUp!(pointer(type, lx, ly)));
}

test("in cursor mode a pen on bare paper draws nothing", () => {
  const { canvas, calls } = mount({ cursorMode: true });
  act(() => canvas.props.onPointerDown(pointer("pen", 600, 600)));
  act(() => canvas.props.onPointerUp(pointer("pen", 610, 610)));
  assert.equal(calls.down, 0);
  assert.equal(calls.up, 0);
  assert.equal(canvas.props.style.cursor, "default");
});

test("in cursor mode a pen on a figure grabs the figure", () => {
  const { canvas, calls, moved } = mount({ cursorMode: true });
  act(() => canvas.props.onPointerDown(pointer("pen", 150, 150)));
  act(() => canvas.props.onPointerMove(pointer("pen", 170, 170)));
  assert.equal(calls.down, 0);
  assert.deepEqual(moved, [0]);
});

test("without cursor mode the same pen inks", () => {
  const { canvas, calls, menus } = mount({});
  act(() => canvas.props.onPointerDown(pointer("pen", 600, 600)));
  act(() => canvas.props.onPointerUp(pointer("pen", 610, 610)));
  assert.equal(calls.down, 1);
  assert.equal(calls.up, 1);
  assert.equal(menus.length, 0);
});

// OneNote's select mode: a drag on bare paper loops strokes, a drag on the
// selection moves it, and a tap brings up the mini menu.

test("in cursor mode a drag on bare paper lassos", () => {
  const { canvas, calls, lassos, menus } = mount({ cursorMode: true });
  gesture(canvas, "pen", [[600, 600], [700, 600], [700, 700], [600, 700]]);
  assert.equal(calls.down, 0);
  assert.equal(lassos.length, 1);
  assert.deepEqual(lassos[0], [600, 600, 700, 600, 700, 700, 600, 700]);
  assert.equal(menus.length, 0);
});

test("in cursor mode a mouse drag on bare paper lassos too", () => {
  const { canvas, lassos } = mount({ cursorMode: true });
  gesture(canvas, "mouse", [[600, 600], [700, 600], [700, 700], [600, 700]]);
  assert.equal(lassos.length, 1);
});

test("in cursor mode a drag that starts on the selection moves it", () => {
  const { canvas, shifts, lassos, menus } = mount({ cursorMode: true, selectionBounds: [500, 500, 800, 800] });
  gesture(canvas, "pen", [[600, 600], [630, 610], [650, 620]]);
  assert.deepEqual(shifts, [[50, 20]]);
  assert.equal(lassos.length, 0);
  assert.equal(menus.length, 0);
});

test("in cursor mode a figure still wins over the lasso", () => {
  const { canvas, moved, lassos } = mount({ cursorMode: true });
  gesture(canvas, "pen", [[150, 150], [170, 170], [190, 190]]);
  assert.deepEqual(moved, [0, 0]);
  assert.equal(lassos.length, 0);
});

test("in cursor mode a tap on bare paper opens the menu where it landed", () => {
  const { canvas, lassos, menus } = mount({ cursorMode: true });
  gesture(canvas, "pen", [[600, 600]]);
  assert.deepEqual(menus, [{ x: 600, y: 600 }]);
  assert.equal(lassos.length, 0);
});

test("a tap that jitters a little is still a tap, not a lasso", () => {
  const { canvas, lassos, menus } = mount({ cursorMode: true });
  gesture(canvas, "pen", [[600, 600], [602, 601], [603, 602]]);
  assert.equal(lassos.length, 0);
  assert.equal(menus.length, 1);
});

test("a tap on the selection opens the menu and moves nothing", () => {
  const { canvas, shifts, menus } = mount({ cursorMode: true, selectionBounds: [500, 500, 800, 800] });
  gesture(canvas, "pen", [[600, 600], [602, 601]]);
  // The drag preview still ends, by nothing.
  assert.deepEqual(shifts, [[0, 0]]);
  assert.deepEqual(menus, [{ x: 602, y: 601 }]);
});

test("with the lasso tool a tap opens the same menu", () => {
  const { canvas, menus } = mount({ tool: "lasso" });
  gesture(canvas, "pen", [[600, 600]]);
  assert.equal(menus.length, 1);
});

test("a right-click on the page opens the menu instead of the browser's", () => {
  const { canvas, menus } = mount({});
  let prevented = false;
  act(() =>
    canvas.props.onContextMenu({ clientX: 40, clientY: 50, preventDefault: () => (prevented = true) }),
  );
  assert.equal(prevented, true);
  assert.deepEqual(menus, [{ x: 40, y: 50 }]);
});
