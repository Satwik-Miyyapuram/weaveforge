/**
 * The page's Paste menu: a right-click, or a long press in pointer mode, opens
 * it; Paste reads the clipboard and hands it to the page's own paste doors.
 */
import { afterEach, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, createRef } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { InkPage } from "../ui/ink-page";
import { readClipboardPayload } from "../ui/ink-paste-menu";
import { closeContextMenu, contextMenuState } from "@/components/context-menu-store";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);
afterEach(() => {
  closeContextMenu();
  mock.timers.reset();
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { window?: unknown }).window ??= { requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;

function pointer(x: number, y: number, pointerType = "touch") {
  return {
    pointerId: 3,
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

function page(pastes: number[], cursorMode: boolean) {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(InkPage, {
        pageIndex: 0,
        pageSize: { width: 1000, height: 1400 },
        scale: 1,
        paper: "blank",
        tool: "pen",
        cursorMode,
        project: (x, y) => ({ x, y }),
        penHandlers: { onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {} },
        canvasRef: createRef<HTMLCanvasElement>() as React.RefObject<HTMLCanvasElement>,
        sheetRef: createRef<HTMLDivElement>() as React.RefObject<HTMLDivElement>,
        view: { width: 1000, height: 1400 },
        onErase: () => {},
        penOnly: true,
        penSeen: true,
        onPaste: () => void pastes.push(1),
      }),
    );
  });
  return () => renderer.root.findByType("canvas");
}

function pasteItem() {
  const items = contextMenuState()?.items ?? [];
  return items.find((item) => item.id === "ink-paste");
}

test("a right-click opens a menu whose Paste pastes", () => {
  const pastes: number[] = [];
  const canvas = page(pastes, false);
  let prevented = false;
  act(() => canvas().props.onContextMenu({ clientX: 50, clientY: 60, preventDefault: () => void (prevented = true) }));
  assert.ok(prevented, "the browser's own menu stays shut");
  const item = pasteItem();
  assert.ok(item, "Paste is offered");
  item.onSelect?.();
  assert.equal(pastes.length, 1);
});

test("a long press in pointer mode opens the menu; a moved press does not", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const pastes: number[] = [];
  const canvas = page(pastes, true);
  act(() => canvas().props.onPointerDown(pointer(100, 100)));
  act(() => mock.timers.tick(600));
  assert.ok(pasteItem(), "held: the menu is open");
  act(() => canvas().props.onPointerUp(pointer(100, 100)));
  closeContextMenu();

  act(() => canvas().props.onPointerDown(pointer(100, 100)));
  act(() => canvas().props.onPointerMove(pointer(160, 100)));
  act(() => mock.timers.tick(600));
  assert.equal(pasteItem(), undefined, "a drag is not a hold");
  act(() => canvas().props.onPointerUp(pointer(160, 100)));

  act(() => canvas().props.onPointerDown(pointer(100, 100)));
  act(() => canvas().props.onPointerUp(pointer(100, 100)));
  act(() => mock.timers.tick(600));
  assert.equal(pasteItem(), undefined, "a tap is not a hold");
});

test("the clipboard's images come back as files and its text as text", async () => {
  const png = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const clipboard = {
    read: async () => [
      { types: ["image/png"], getType: async () => png },
      { types: ["text/plain"], getType: async () => new Blob(["hello"], { type: "text/plain" }) },
    ],
    readText: async () => "unused",
  };
  const payload = await readClipboardPayload(clipboard);
  assert.equal(payload.files.length, 1);
  assert.equal(payload.files[0]!.type, "image/png");
  assert.equal(payload.text, "hello");
});

test("a clipboard that refuses read() still gives its text", async () => {
  const clipboard = {
    read: async () => {
      throw new Error("denied");
    },
    readText: async () => "plain",
  };
  assert.deepEqual(await readClipboardPayload(clipboard), { files: [], text: "plain" });
});

test("a clipboard that refuses everything is empty", async () => {
  const clipboard = {
    read: async () => {
      throw new Error("denied");
    },
    readText: async () => {
      throw new Error("denied");
    },
  };
  assert.deepEqual(await readClipboardPayload(clipboard), { files: [], text: "" });
});
