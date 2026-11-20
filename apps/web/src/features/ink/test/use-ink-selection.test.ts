/**
 * What the lasso's strokes can do on a note (I12, I2): cut, duplicate and
 * paste them, and get them back with Undo after a delete.
 */
import { afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { renderHook } from "@/lib/test/react-harness";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore, toWasmInkStrokes, typedCore } from "@/lib/rust-core";
import { toasts } from "@/lib/toast/parts";
import type { InkWorkerMessage } from "../application/capture-protocol";
import { useInkSelection, type UseInkSelectionOptions } from "../ui/use-ink-selection";

before(loadTestCore);

type Listener = (event: unknown) => void;
const g = globalThis as { window?: unknown; document?: unknown; navigator?: unknown };
let listeners: Record<string, Listener[]> = {};
let saved: { window: unknown; document: unknown; navigator: PropertyDescriptor | undefined };
let clipboard = "";
const wrap = { contains: () => true };

beforeEach(() => {
  listeners = {};
  clipboard = "";
  saved = {
    window: g.window,
    document: g.document,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
  };
  g.window = {
    addEventListener: (type: string, fn: Listener) => void (listeners[type] ??= []).push(fn),
    removeEventListener: (type: string, fn: Listener) => {
      listeners[type] = (listeners[type] ?? []).filter((l) => l !== fn);
    },
  };
  g.document = { activeElement: {} };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text: string) => void (clipboard = text),
        readText: async () => clipboard,
      },
    },
  });
});

afterEach(() => {
  for (const t of toasts.snapshot()) toasts.dismiss(t.id);
  g.window = saved.window;
  g.document = saved.document;
  if (saved.navigator) Object.defineProperty(globalThis, "navigator", saved.navigator);
  else delete g.navigator;
});

const stroke = (x: number, y: number) =>
  typedCore().makeInkStroke({ points: [x, y, x + 100, y + 20], pressures: [100, 200], width: 9, colour: "red" });

function options(sent: InkWorkerMessage[], extra: Partial<UseInkSelectionOptions> = {}): UseInkSelectionOptions {
  return {
    send: (message) => void sent.push(message),
    scheduleSave: () => {},
    selection: [11, 12],
    setSelection: () => {},
    setSelectionBounds: () => {},
    requestModel: async () => ({ lines: [] }) as never,
    sheetInk: { pageIndex: 0, strokes: [stroke(10, 20), stroke(300, 400)], ids: [11, 12] } as never,
    pageSize: { width: 2100, height: 2970 },
    wrapRef: { current: wrap as unknown as HTMLElement },
    onUndo: () => {},
    ...extra,
  };
}

function fire(type: string, data: Record<string, string> = {}) {
  let prevented = false;
  const event = {
    target: { tagName: "DIV", isContentEditable: false },
    clipboardData: {
      setData: (_kind: string, text: string) => void (data["text/plain"] = text),
      getData: (kind: string) => data[kind] ?? "",
    },
    preventDefault: () => void (prevented = true),
  };
  for (const l of listeners[type] ?? []) l(event);
  return { prevented, data };
}

test("a delete says how many strokes went and Undo brings them back", async () => {
  const sent: InkWorkerMessage[] = [];
  let undone = 0;
  const h = await renderHook(() => useInkSelection(options(sent, { onUndo: () => void undone++ })), undefined);
  h.current.onDeleteSelection();
  assert.deepEqual(sent, [{ type: "delete-selection" }]);
  const [toast] = toasts.snapshot();
  assert.equal(toast?.message, "Deleted 2 strokes");
  assert.equal(toast?.actionLabel, "Undo");
  toasts.act(toast!.id);
  assert.equal(undone, 1);
  await h.unmount();
});

test("a delete of one stroke says stroke", async () => {
  const h = await renderHook(() => useInkSelection(options([], { selection: [12] })), undefined);
  h.current.onDeleteSelection();
  assert.equal(toasts.snapshot()[0]?.message, "Deleted 1 stroke");
  await h.unmount();
});

test("Ctrl+X puts the strokes on the clipboard and takes them off the page, quietly", async () => {
  const sent: InkWorkerMessage[] = [];
  const h = await renderHook(() => useInkSelection(options(sent)), undefined);
  const { prevented, data } = fire("cut");
  assert.equal(prevented, true);
  assert.equal(readyCore().parseStrokeClip(data["text/plain"])?.length, 2);
  assert.deepEqual(sent, [{ type: "delete-selection" }]);
  assert.equal(toasts.snapshot().length, 0);
  await h.unmount();
});

test("a cut from the menu goes through the clipboard too", async () => {
  const sent: InkWorkerMessage[] = [];
  const h = await renderHook(() => useInkSelection(options(sent)), undefined);
  await h.current.onCut();
  assert.equal(readyCore().parseStrokeClip(clipboard)?.length, 2);
  assert.deepEqual(sent, [{ type: "delete-selection" }]);
  assert.equal(toasts.snapshot().length, 0);
  await h.unmount();
});

test("a cut with nothing selected does nothing", async () => {
  const sent: InkWorkerMessage[] = [];
  const h = await renderHook(() => useInkSelection(options(sent, { selection: [] })), undefined);
  const { prevented } = fire("cut");
  assert.equal(prevented, false);
  assert.deepEqual(sent, []);
  await h.unmount();
});

test("duplicate drops a copy just clear of the original", async () => {
  const sent: InkWorkerMessage[] = [];
  const h = await renderHook(() => useInkSelection(options(sent, { selection: [11] })), undefined);
  h.current.onDuplicate();
  assert.equal(sent.length, 1);
  const message = sent[0] as Extract<InkWorkerMessage, { type: "add-strokes" }>;
  assert.equal(message.type, "add-strokes");
  assert.equal(message.strokes.length, 1);
  assert.deepEqual([...message.strokes[0]!.points], [60, 70, 160, 90]);
  await h.unmount();
});

test("paste from the menu reads the clipboard and adds its strokes", async () => {
  clipboard = readyCore().strokeClipText(toWasmInkStrokes([stroke(1000, 1000)]));
  const sent: InkWorkerMessage[] = [];
  const h = await renderHook(() => useInkSelection(options(sent)), undefined);
  await h.current.onPasteStrokes();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.type, "add-strokes");
  await h.unmount();
});

test("paste from the menu with text on the clipboard adds nothing", async () => {
  clipboard = "hello";
  const sent: InkWorkerMessage[] = [];
  const h = await renderHook(() => useInkSelection(options(sent)), undefined);
  await h.current.onPasteStrokes();
  assert.deepEqual(sent, []);
  await h.unmount();
});
