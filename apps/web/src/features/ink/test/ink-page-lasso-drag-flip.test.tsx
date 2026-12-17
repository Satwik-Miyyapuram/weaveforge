/**
 * A press on a flowing note flips the live sheet to the one under the pointer
 * before anything projects. The selection's box moves with that flip, so a
 * press inside the box drags it — even when the press lands on the next sheet.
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
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;

const H = 1400;

function pointer(x: number, y: number) {
  return {
    pointerId: 7,
    pointerType: "pen",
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

test("a press inside the box on the next sheet drags the selection, not a new lasso", () => {
  // The client space is the whole note; the live sheet is `origin` down it.
  let origin = 0;
  const lassos: number[][] = [];
  const moves: [number, number][] = [];
  // The worker's box across the seam, in the whole note's space.
  const box = [100, H - 100, 200, H + 100] as const;
  let renderer!: ReactTestRenderer;
  const props = (pageIndex: number): InkPageProps => ({
    pageIndex,
    pageSize: { width: 1000, height: H },
    scale: 1,
    paper: "blank",
    tool: "lasso",
    project: (x, y) => ({ x, y: y - origin }),
    penHandlers: { onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {} },
    canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
    sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
    view: { width: 1000, height: H },
    onErase: () => {},
    penOnly: true,
    penSeen: true,
    selectionBounds: [box[0], box[1] - pageIndex * H, box[2], box[3] - pageIndex * H],
    onLasso: (path) => void lassos.push([...path]),
    onMoveSelection: (dx, dy) => void moves.push([dx, dy]),
    // The host flips synchronously (flushSync) and the sheet re-renders.
    ensurePage: (_x, y) => {
      const target = Math.floor(y / H);
      if (target * H === origin) return false;
      origin = target * H;
      // The renderer has it at runtime; its types leave it out.
      const sync = renderer as unknown as { unstable_flushSync: (fn: () => void) => void };
      sync.unstable_flushSync(() => renderer.update(createElement(InkPage, props(target))));
      return true;
    },
  });
  act(() => {
    renderer = create(createElement(InkPage, props(0)));
  });
  const canvas = () => renderer.root.findByType("canvas");
  canvas().props.onPointerDown(pointer(150, H + 50));
  act(() => {});
  act(() => canvas().props.onPointerMove(pointer(180, H + 50)));
  act(() => canvas().props.onPointerUp(pointer(180, H + 50)));
  assert.deepEqual(lassos, []);
  assert.deepEqual(moves, [[30, 0]]);
});

test("a press inside the drawn box drags it, even for a straight stroke's zero-width bounds", () => {
  const lassos: number[][] = [];
  const moves: [number, number][] = [];
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(InkPage, {
        pageIndex: 0,
        pageSize: { width: 1000, height: H },
        scale: 1,
        paper: "blank",
        tool: "lasso",
        project: (x, y) => ({ x, y }),
        penHandlers: { onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {} },
        canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
        sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
        view: { width: 1000, height: H },
        onErase: () => {},
        penOnly: true,
        penSeen: true,
        // A vertical line: no width at all.
        selectionBounds: [500, 100, 500, 400],
        onLasso: (path) => void lassos.push([...path]),
        onMoveSelection: (dx, dy) => void moves.push([dx, dy]),
      }),
    );
  });
  const canvas = () => renderer.root.findByType("canvas");
  act(() => canvas().props.onPointerDown(pointer(490, 200)));
  act(() => canvas().props.onPointerMove(pointer(560, 200)));
  act(() => canvas().props.onPointerUp(pointer(560, 200)));
  assert.deepEqual(lassos, []);
  assert.deepEqual(moves, [[70, 0]]);
});

/** A sheet with a selection made by the pen's barrel while the pen tool stays on. */
function penSheet(clears: number[], lassos: number[][]) {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(InkPage, {
        pageIndex: 0,
        pageSize: { width: 1000, height: H },
        scale: 1,
        paper: "blank",
        tool: "pen",
        project: (x, y) => ({ x, y }),
        penHandlers: { onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {} },
        canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
        sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
        view: { width: 1000, height: H },
        onErase: () => {},
        penOnly: true,
        penSeen: true,
        selectionBounds: [100, 100, 200, 200],
        onLasso: (path) => void lassos.push([...path]),
        onClearSelection: () => void clears.push(1),
      }),
    );
  });
  return () => renderer.root.findByType("canvas");
}

test("after a barrel lasso, a plain pen press elsewhere drops the selection and writes", () => {
  const clears: number[] = [];
  const lassos: number[][] = [];
  const canvas = penSheet(clears, lassos);
  act(() => canvas().props.onPointerDown(pointer(600, 600)));
  act(() => canvas().props.onPointerUp(pointer(600, 600)));
  assert.equal(clears.length, 1);
  assert.deepEqual(lassos, []);
});

test("a plain pen press inside the box drops the selection too: the pen writes, it does not drag", () => {
  const clears: number[] = [];
  const canvas = penSheet(clears, []);
  act(() => canvas().props.onPointerDown(pointer(150, 150)));
  act(() => canvas().props.onPointerUp(pointer(150, 150)));
  assert.equal(clears.length, 1);
});

const barrel = (x: number, y: number) => ({ ...pointer(x, y), buttons: 3 }) as ReturnType<typeof pointer>;

test("a barrel loop elsewhere drops the old selection and selects the new loop", () => {
  const clears: number[] = [];
  const lassos: number[][] = [];
  const canvas = penSheet(clears, lassos);
  act(() => canvas().props.onPointerDown(barrel(600, 600)));
  act(() => canvas().props.onPointerMove(barrel(700, 600)));
  act(() => canvas().props.onPointerMove(barrel(700, 700)));
  act(() => canvas().props.onPointerUp(barrel(600, 700)));
  assert.equal(clears.length, 1);
  assert.equal(lassos.length, 1);
});

test("a barrel tap outside the box drops the selection and selects nothing", () => {
  const clears: number[] = [];
  const lassos: number[][] = [];
  const canvas = penSheet(clears, lassos);
  act(() => canvas().props.onPointerDown(barrel(600, 600)));
  act(() => canvas().props.onPointerUp(barrel(600, 600)));
  assert.equal(clears.length, 1);
  assert.deepEqual(lassos, []);
});

function moveSheet(clears: number[], moves: number[][]) {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(InkPage, {
        pageIndex: 0,
        pageSize: { width: 1000, height: H },
        scale: 1,
        paper: "blank",
        tool: "pen",
        project: (x, y) => ({ x, y }),
        penHandlers: { onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {} },
        canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
        sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
        view: { width: 1000, height: H },
        onErase: () => {},
        penOnly: true,
        penSeen: true,
        selectionBounds: [100, 100, 200, 200],
        onMoveSelection: (dx, dy) => void moves.push([dx, dy]),
        onClearSelection: () => void clears.push(1),
      }),
    );
  });
  return () => renderer.root.findByType("canvas");
}

test("a barrel drag of the box moves it, then the selection is done", () => {
  const clears: number[] = [];
  const moves: number[][] = [];
  const canvas = moveSheet(clears, moves);
  act(() => canvas().props.onPointerDown(barrel(150, 150)));
  act(() => canvas().props.onPointerMove(barrel(250, 150)));
  act(() => canvas().props.onPointerUp(barrel(250, 150)));
  assert.deepEqual(moves, [[100, 0]]);
  assert.equal(clears.length, 1);
});

test("a barrel tap inside the box keeps the selection for the chip", () => {
  const clears: number[] = [];
  const moves: number[][] = [];
  const canvas = moveSheet(clears, moves);
  act(() => canvas().props.onPointerDown(barrel(150, 150)));
  act(() => canvas().props.onPointerUp(barrel(150, 150)));
  assert.deepEqual(moves, [[0, 0]]);
  assert.equal(clears.length, 0);
});
