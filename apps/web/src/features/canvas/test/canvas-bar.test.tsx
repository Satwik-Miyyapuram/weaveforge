/**
 * The freeform page is drawn on the ink page's own board: its bar is the ink
 * bar, with the page's add and Excalidraw items in the ink bar's More menu.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { MenuSections } from "@/features/ink";
import { loadTestCore } from "@/lib/test/load-test-core";
import { canvasMoreSections } from "../ui/canvas-bar";

before(loadTestCore);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

function render(element: ReturnType<typeof createElement>): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(element);
  });
  return tree;
}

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

test("canvas-editor draws on the ink page's board with its bar, not pen, zoom or erase code of its own", () => {
  const editor = src("../ui/canvas-editor.tsx");
  assert.match(editor, /<InkHost/);
  assert.match(editor, /board=\{\{/);
  assert.match(editor, /moreSections: canvasMoreSections\(/);
  assert.doesNotMatch(editor, /type="color"/);
  assert.doesNotMatch(editor, /ToolbarSlot/);
  assert.doesNotMatch(editor, /InkLayer|canvas-surface|onWheel/);
});

test("the ink bar's Undo and Redo reach the cards through the board's history", () => {
  const editor = src("../ui/canvas-editor.tsx");
  assert.match(editor, /history: \{/);
  assert.match(editor, /takeStep\(/);
  assert.match(editor, /inkSteps,/);
  const host = src("../../ink/ui/ink-host.tsx");
  assert.match(host, /canUndo=\{pageHistory\.canUndo \|\| Boolean\(board\?\.history\?\.canUndo\)\}/);
  assert.match(host, /canRedo=\{pageHistory\.canRedo \|\| Boolean\(board\?\.history\?\.canRedo\)\}/);
  assert.match(host, /if \(!board\?\.history\?\.undo\(\)\) onUndo\(\);/);
  assert.match(host, /if \(!board\?\.history\?\.redo\(\)\) onRedo\(\);/);
  assert.match(host, /inkSteps\?\.\(pageHistory\.undoSteps, pageHistory\.redoSteps\)/);
});
