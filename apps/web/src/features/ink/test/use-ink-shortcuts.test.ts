/**
 * The ink shortcuts stay out of fields that own their keys (21-20): a bare
 * `e` typed in a contenteditable or picked in a select is not the eraser.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { renderHook } from "@/lib/test/react-harness";
import { inkPlainKey, useInkShortcuts, type InkShortcutsDeps } from "../ui/use-ink-shortcuts";

type Listener = (event: KeyboardEvent) => void;
const g = globalThis as { window?: unknown };
let listeners: Listener[] = [];
let savedWindow: unknown;

beforeEach(() => {
  listeners = [];
  savedWindow = g.window;
  g.window = {
    addEventListener: (type: string, fn: Listener) => {
      if (type === "keydown") listeners.push(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      if (type === "keydown") listeners = listeners.filter((l) => l !== fn);
    },
  };
});

afterEach(() => {
  g.window = savedWindow;
});

function deps(tools: string[]): InkShortcutsDeps {
  return {
    send: () => {},
    onUndo: () => {},
    onRedo: () => {},
    setTool: (tool) => void tools.push(tool),
    onColourChange: () => {},
    selectionCount: 0,
    clearSelection: () => {},
    onDeleteSelection: () => {},
    recognise: () => {},
    onPrint: () => {},
    onExportPng: () => {},
    onExportSvg: () => {},
    scrollRef: { current: null },
    setZoom: () => {},
  };
}

function press(key: string, target: unknown, shiftKey = false): boolean {
  let prevented = false;
  const event = {
    key,
    code: "",
    target,
    metaKey: false,
    ctrlKey: false,
    shiftKey,
    altKey: false,
    preventDefault: () => void (prevented = true),
  } as unknown as KeyboardEvent;
  for (const l of listeners) l(event);
  return prevented;
}

const el = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable });

test("a key on the page picks the tool", async () => {
  const tools: string[] = [];
  const h = await renderHook(() => useInkShortcuts(deps(tools)), undefined);
  press("e", el("DIV"));
  assert.deepEqual(tools, ["eraser"]);
  await h.unmount();
});

function pressCtrl(key: string): boolean {
  let prevented = false;
  const event = {
    key,
    code: "",
    target: el("DIV"),
    metaKey: false,
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    preventDefault: () => void (prevented = true),
  } as unknown as KeyboardEvent;
  for (const l of listeners) l(event);
  return prevented;
}

test("Ctrl+Y redoes, as Ctrl+Shift+Z does (I4)", async () => {
  let redone = 0;
  const h = await renderHook(
    () => useInkShortcuts({ ...deps([]), onRedo: () => void redone++ }),
    undefined,
  );
  assert.equal(pressCtrl("y"), true);
  assert.equal(redone, 1);
  await h.unmount();
});

test("1-5 pick the bar's quick colours, not a fixed palette (I3)", async () => {
  const picked: string[] = [];
  const h = await renderHook(
    () =>
      useInkShortcuts({
        ...deps([]),
        quickColours: ["red", "blue", "green", "pink", "orange"],
        onColourChange: (c) => void picked.push(c),
      }),
    undefined,
  );
  for (const k of ["1", "2", "3", "4", "5", "6"]) press(k, el("DIV"));
  assert.deepEqual(picked, ["red", "blue", "green", "pink", "orange"]);
  await h.unmount();
});

test("a bare s no longer picks the hidden shape tool (I21)", async () => {
  const tools: string[] = [];
  const h = await renderHook(() => useInkShortcuts(deps(tools)), undefined);
  press("s", el("DIV"));
  assert.deepEqual(tools, []);
  await h.unmount();
});

test("inkPlainKey maps the tool and colour keys the note and the PDF share (I5)", () => {
  assert.deepEqual(inkPlainKey("P"), { kind: "tool", tool: "pen" });
  assert.deepEqual(inkPlainKey("h"), { kind: "tool", tool: "highlighter" });
  assert.deepEqual(inkPlainKey("e"), { kind: "tool", tool: "eraser" });
  assert.deepEqual(inkPlainKey("l"), { kind: "tool", tool: "lasso" });
  assert.deepEqual(inkPlainKey("v"), { kind: "cursor" });
  assert.deepEqual(inkPlainKey("1"), { kind: "slot", slot: 0 });
  assert.deepEqual(inkPlainKey("6"), { kind: "slot", slot: 5 });
  assert.equal(inkPlainKey("7"), null);
  assert.equal(inkPlainKey("s"), null);
  assert.equal(inkPlainKey("r"), null);
});

test("a key a field owns does not pick a tool", async () => {
  const tools: string[] = [];
  const h = await renderHook(() => useInkShortcuts(deps(tools)), undefined);
  press("e", el("INPUT"));
  press("e", el("TEXTAREA"));
  press("e", el("SELECT"));
  press("e", el("OPTION"));
  press("e", el("DIV", true));
  assert.deepEqual(tools, []);
  await h.unmount();
});

test("arrows nudge the selection, Shift nudges it further", async () => {
  const nudges: [number, number][] = [];
  const h = await renderHook(
    () =>
      useInkShortcuts({
        ...deps([]),
        selectionCount: 2,
        onNudgeSelection: (dx, dy) => void nudges.push([dx, dy]),
      }),
    undefined,
  );
  assert.equal(press("ArrowLeft", el("DIV")), true);
  press("ArrowRight", el("DIV"));
  press("ArrowUp", el("DIV"));
  press("ArrowDown", el("DIV"), true);
  assert.deepEqual(nudges, [[-10, 0], [10, 0], [0, -10], [0, 100]]);
  await h.unmount();
});

test("arrows with nothing selected leave the page to scroll", async () => {
  const nudges: [number, number][] = [];
  const h = await renderHook(
    () => useInkShortcuts({ ...deps([]), onNudgeSelection: (dx, dy) => void nudges.push([dx, dy]) }),
    undefined,
  );
  assert.equal(press("ArrowDown", el("DIV")), false);
  assert.deepEqual(nudges, []);
  await h.unmount();
});

test("arrows in a field move its caret, not the strokes", async () => {
  const nudges: [number, number][] = [];
  const h = await renderHook(
    () =>
      useInkShortcuts({
        ...deps([]),
        selectionCount: 1,
        onNudgeSelection: (dx, dy) => void nudges.push([dx, dy]),
      }),
    undefined,
  );
  press("ArrowLeft", el("INPUT"));
  assert.deepEqual(nudges, []);
  await h.unmount();
});

test("a key on a button still picks the tool", async () => {
  const tools: string[] = [];
  const h = await renderHook(() => useInkShortcuts(deps(tools)), undefined);
  press("p", el("BUTTON"));
  assert.equal(tools.length, 1);
  await h.unmount();
});
