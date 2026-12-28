/**
 * The canvas's cards lie on the ink board: the Text tool drags out a box, the
 * select tool clicks a text card open, drags a card to move it and drags its
 * corner to resize it. Everything else is the ink page's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { InkBoardView } from "@/features/ink";
import { boardPageTransform, toBoard } from "../application/canvas-board";
import type { CanvasFile } from "../application/canvas-doc";
import { CanvasBoardLayer, type CanvasBoardActions } from "../ui/canvas-board-layer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// No DOM here: nothing is a text field.
(globalThis as { HTMLElement?: unknown }).HTMLElement ??= class {};

const SCALE = 0.5;
const RECT = { left: 0, top: 0 };
/** The client point over canvas point (x, y). */
const over = (x: number, y: number) => ({ clientX: RECT.left + toBoard(x) * SCALE, clientY: RECT.top + toBoard(y) * SCALE });

const FILE: CanvasFile = {
  nodes: [
    { id: "t", type: "text", text: "hi", x: 0, y: 0, width: 200, height: 100 },
    { id: "f", type: "file", file: "a.png", x: 400, y: 0, width: 100, height: 100 },
  ],
  edges: [],
};

interface Log {
  calls: string[];
  file: CanvasFile;
  created: { x: number; y: number; width: number; height: number }[];
  left: number;
}

function setup(tool: Partial<InkBoardView> = {}) {
  const log: Log = { calls: [], file: FILE, created: [], left: 0 };
  const actions: CanvasBoardActions = {
    press: () => log.calls.push("press"),
    select: (ids) => log.calls.push(`select:${[...ids].join(",")}`),
    withMembers: (ids) => new Set(ids),
    fileNow: () => FILE,
    preview: (change) => {
      log.file = change(log.file);
    },
    commit: (base) => log.calls.push(`commit:${base === FILE}`),
    beginEdit: (id) => log.calls.push(`edit:${id}`),
    endEdit: () => log.calls.push("end"),
    createText: (box) => log.created.push(box),
  };
  const view: InkBoardView = { scale: SCALE, pointer: true, boxTool: false, leaveBoxTool: () => log.left++, ...tool };
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      createElement(CanvasBoardLayer, {
        view,
        file: FILE,
        prefix: "",
        selected: new Set<string>(),
        editingId: null,
        pictureUrls: new Map(),
        paste: { upload: async () => "" } as never,
        openFile: () => false,
        actions,
      }),
    );
  });
  const root = tree.root.findByProps({ className: "canvas-board" });
  /** A pointer event at canvas (x, y) whose target is inside `id`'s card (or its resize handle). */
  const event = (x: number, y: number, on?: { id: string; resize?: boolean | string }) => ({
    ...over(x, y),
    pointerId: 1,
    button: 0,
    shiftKey: false,
    pointerType: "mouse",
    target: {
      closest: (sel: string) =>
        sel === "[data-node-id]" && on
          ? { dataset: { nodeId: on.id } }
          : sel === "[data-resize]" && on?.resize
            ? typeof on.resize === "string"
              ? { dataset: { resize: on.resize } }
              : {}
            : null,
    },
    currentTarget: { getBoundingClientRect: () => RECT, setPointerCapture: () => {} },
    stopPropagation: () => {},
    preventDefault: () => {},
  });
  const fire = (name: "onPointerDown" | "onPointerMove" | "onPointerUp", e: ReturnType<typeof event>) =>
    act(() => {
      root.props[name](e);
    });
  return { log, tree, fire, event };
}

test("the cards are drawn in canvas pixels on the board's scale", () => {
  const { tree } = setup();
  const page = tree.root.findByProps({ className: "canvas-page" });
  assert.equal(page.props.style.transform, boardPageTransform(SCALE));
});

test("a Text tool drag makes a box of the dragged size, puts the tool down and opens it", () => {
  const { log, fire, event } = setup({ pointer: false, boxTool: true });
  fire("onPointerDown", event(100, 50));
  fire("onPointerMove", event(300, 250));
  fire("onPointerUp", event(300, 250));
  assert.deepEqual(log.created, [{ x: 100, y: 50, width: 200, height: 200 }]);
  assert.equal(log.left, 1);
});

test("a Text tool click makes a box of the usual size there", () => {
  const { log, fire, event } = setup({ pointer: false, boxTool: true });
  fire("onPointerDown", event(10, 20));
  fire("onPointerUp", event(10, 20));
  assert.equal(log.created.length, 1);
  assert.equal(log.created[0]!.x, 10);
  assert.equal(log.created[0]!.y, 20);
  assert.ok(log.created[0]!.width >= 40);
});

test("a click on a text card selects it and opens it for typing", () => {
  const { log, fire, event } = setup();
  fire("onPointerDown", event(10, 10, { id: "t" }));
  fire("onPointerUp", event(10, 10, { id: "t" }));
  assert.ok(log.calls.includes("select:t"));
  assert.ok(log.calls.includes("edit:t"));
});

test("a click on a picture selects it but opens nothing", () => {
  const { log, fire, event } = setup();
  fire("onPointerDown", event(410, 10, { id: "f" }));
  fire("onPointerUp", event(410, 10, { id: "f" }));
  assert.ok(log.calls.includes("select:f"));
  assert.ok(!log.calls.some((c) => c.startsWith("edit:")));
});

test("a drag on a card prevents browser text selection/drag ghosts, moves it, and closes as one history step", () => {
  const { log, fire, event } = setup();
  let prevented = false;
  const down = { ...event(10, 10, { id: "t" }), preventDefault: () => { prevented = true; } };
  fire("onPointerDown", down);
  assert.equal(prevented, true);
  fire("onPointerMove", event(60, 30, { id: "t" }));
  fire("onPointerUp", event(60, 30, { id: "t" }));
  const t = log.file.nodes.find((n) => n.id === "t")!;
  assert.deepEqual([t.x, t.y], [50, 20]);
  assert.ok(log.calls.includes("commit:true"));
  assert.ok(!log.calls.some((c) => c.startsWith("edit:")), "a drag does not open the card");
});

test("a drag on a card's corner resizes it, never below the smallest size", () => {
  const { log, fire, event } = setup();
  fire("onPointerDown", event(200, 100, { id: "t", resize: true }));
  fire("onPointerMove", event(260, 120, { id: "t", resize: true }));
  let t = log.file.nodes.find((n) => n.id === "t")!;
  assert.deepEqual([t.width, t.height], [260, 120]);
  fire("onPointerMove", event(-500, -500, { id: "t", resize: true }));
  t = log.file.nodes.find((n) => n.id === "t")!;
  assert.deepEqual([t.width, t.height], [40, 40]);
  fire("onPointerUp", event(-500, -500, { id: "t", resize: true }));
  assert.ok(log.calls.includes("commit:true"));
});

test("a drag on a card's west or north edge moves that edge while anchoring the opposite edge", () => {
  const { log, fire, event } = setup();
  fire("onPointerDown", event(0, 0, { id: "t", resize: "nw" }));
  fire("onPointerMove", event(-40, 20, { id: "t", resize: "nw" }));
  let t = log.file.nodes.find((n) => n.id === "t")!;
  assert.deepEqual([t.x, t.y, t.width, t.height], [-40, 20, 240, 80]);
  // Dragging past minimum size clamps at the opposite edge (200, 100) minus 40.
  fire("onPointerMove", event(500, 500, { id: "t", resize: "nw" }));
  t = log.file.nodes.find((n) => n.id === "t")!;
  assert.deepEqual([t.x, t.y, t.width, t.height], [160, 60, 40, 40]);
  fire("onPointerUp", event(500, 500, { id: "t", resize: "nw" }));
  assert.ok(log.calls.includes("commit:true"));
});

test("with the pen in hand a press on the layer does nothing to the cards", () => {
  const { log, fire, event } = setup({ pointer: false, boxTool: false });
  fire("onPointerDown", event(10, 10, { id: "t" }));
  fire("onPointerUp", event(10, 10, { id: "t" }));
  assert.deepEqual(log.calls, []);
});
