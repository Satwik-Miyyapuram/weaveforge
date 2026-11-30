/**
 * The freeform page's bar is the ink bar's own pieces: its pen colours, its
 * nib row and its More menu, with the page's own widths and actions.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { PAPER_INK_SLOTS } from "@/features/ink/render/map-ink-colour";
import { MenuSections } from "@/features/ink";
import { loadTestCore } from "@/lib/test/load-test-core";
import { CANVAS_PEN_WIDTHS, CanvasPenControls, canvasMoreSections, inkSlotOf } from "../ui/canvas-bar";

before(loadTestCore);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

function withWindow<T>(run: () => T): T {
  const events = new EventTarget();
  const g = globalThis as { window?: unknown };
  const before = g.window;
  g.window = {
    localStorage: { getItem: () => null, setItem: noop },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  try {
    return run();
  } finally {
    g.window = before;
  }
}

function render(element: ReturnType<typeof createElement>): ReactTestRenderer {
  return withWindow(() => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(element);
    });
    return tree;
  });
}

test("inkSlotOf maps every Paper slot back to its key, upper-cased or not, and null otherwise", () => {
  for (const [slot, hex] of Object.entries(PAPER_INK_SLOTS)) {
    assert.equal(inkSlotOf(hex), slot);
    assert.equal(inkSlotOf(hex.toUpperCase()), slot);
  }
  assert.equal(inkSlotOf("#123456"), null);
});

test("the pen's colour is selected among the quick colours; a quick pick reports its Paper hex", () => {
  const picked: string[] = [];
  const tree = render(
    createElement(CanvasPenControls, {
      colour: PAPER_INK_SLOTS.text,
      onColour: (hex: string) => picked.push(hex),
      width: 4,
      onWidth: noop,
    }),
  );
  const swatches = tree.root.findAll((n) => n.type === "button" && /^Ink colour: /.test(String(n.props["aria-label"])));
  const selected = swatches.filter((n) => n.props["aria-pressed"] === true).map((n) => n.props["aria-label"]);
  assert.deepEqual(selected, ["Ink colour: text"]);
  act(() => swatches[0]!.props.onClick());
  const slot = String(swatches[0]!.props["aria-label"]).replace("Ink colour: ", "") as keyof typeof PAPER_INK_SLOTS;
  assert.deepEqual(picked, [PAPER_INK_SLOTS[slot]]);
});

test("the canvas draws four pen widths and presses only the current one", () => {
  const onWidth: number[] = [];
  const tree = render(
    createElement(CanvasPenControls, {
      colour: PAPER_INK_SLOTS.text,
      onColour: noop,
      width: 8,
      onWidth: (w: number) => onWidth.push(w),
    }),
  );
  const nibs = tree.root.findAll((n) => n.type === "button" && /^Pen \d+ px$/.test(String(n.props["aria-label"])));
  assert.deepEqual(
    nibs.map((n) => n.props["aria-label"]),
    ["Pen 2 px", "Pen 4 px", "Pen 8 px", "Pen 16 px"],
  );
  assert.equal(CANVAS_PEN_WIDTHS.length, 4);
  const pressed = nibs.filter((n) => n.props["aria-pressed"] === true).map((n) => n.props["aria-label"]);
  assert.deepEqual(pressed, ["Pen 8 px"]);
  act(() => nibs[3]!.props.onClick());
  assert.deepEqual(onWidth, [16]);
});

test("canvasMoreSections lists add and Excalidraw items in order, each calling its own action once", () => {
  const calls: string[] = [];
  const sections = canvasMoreSections({
    onAddText: () => calls.push("text"),
    onAddGroup: () => calls.push("group"),
    onAddFile: () => calls.push("file"),
    onAddLink: () => calls.push("link"),
    onImport: () => calls.push("import"),
    onExport: () => calls.push("export"),
  });
  const items = sections.flatMap((s) => s.items);
  assert.deepEqual(items.map((i) => i.label), ["Text card", "Group", "Note or file…", "Link…", "Import…", "Export"]);
  for (const item of items) item.onSelect();
  assert.deepEqual(calls, ["text", "group", "file", "link", "import", "export"]);
});

test("the More menu draws the canvas's sections as real buttons", () => {
  const sections = canvasMoreSections({ onAddText: noop, onAddGroup: noop, onAddFile: noop, onAddLink: noop, onImport: noop, onExport: noop });
  const tree = render(createElement(MenuSections, { sections, choose: (run: () => void) => run }));
  for (const label of ["Text card", "Group", "Note or file…", "Link…", "Import…", "Export"]) {
    const buttons = tree.root.findAll((n) => n.type === "button" && n.props.children === label);
    assert.equal(buttons.length, 1, label);
  }
});

test("canvas-editor's bar uses the shared pen controls and More menu, not its own pickers", () => {
  const editor = src("../ui/canvas-editor.tsx");
  assert.match(editor, /<CanvasPenControls/);
  assert.match(editor, /<MoreMenu/);
  assert.doesNotMatch(editor, /type="color"/);
  assert.doesNotMatch(editor, /aria-label="Pen width"/);
  assert.doesNotMatch(editor, />\s*Import Excalidraw\s*</);
  assert.doesNotMatch(editor, />\s*Export Excalidraw\s*</);
});

test("canvas-editor's bar goes in the Editor's top toolbar like the ink bar, with no boxed Text or Group buttons", () => {
  const editor = src("../ui/canvas-editor.tsx");
  assert.match(editor, /<ToolbarSlot>\s*<div className="canvas-editor__bar"/);
  assert.doesNotMatch(editor, />\s*Text\s*<\/Button>/);
  assert.doesNotMatch(editor, />\s*Group\s*<\/Button>/);
});

test("canvas-editor's bar stays on one row outside the Editor too", () => {
  const css = src("../../../app/styles/canvas.css");
  const rule = css.match(/\n\.canvas-editor__bar \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /flex-wrap: nowrap/);
  assert.match(rule, /overflow-x: auto/);
  assert.doesNotMatch(rule, /flex-wrap: wrap/);
});
