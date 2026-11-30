/**
 * The reader draws its chrome with the ink note's own bar: one toolbar, one
 * dock, one set of quick colours. These pin what the reader hands it.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";

import { PaletteDockButton } from "@/components/palette-dock";
import { INK_RENDER_COLOURS } from "@/features/ink/render/parts-1";
import { InkBar } from "@/features/ink/ui/ink-bar";
import { readyCore } from "@/lib/rust-core";
import { InsertMenu, PageField, StablePageField, ViewMenu, WritingPageItem, ZoomPresets } from "../ui/ink-bar-view";
import { NibRow } from "../ui/ink-bar";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BarProps = Parameters<typeof InkBar>[0];

function withWindow<T>(store: Map<string, string>, run: () => T): T {
  const events = new EventTarget();
  const g = globalThis as { window?: unknown };
  const before = g.window;
  g.window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    },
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

const noop = () => {};

function readerBar(extra: Partial<BarProps> = {}): BarProps {
  return {
    tool: "pen",
    colour: "yellow",
    width: 4,
    onTool: noop,
    onColour: noop,
    onWidth: noop,
    onUndo: noop,
    onRedo: noop,
    page: 3,
    pages: 12,
    onPrevPage: noop,
    onNextPage: noop,
    onGoToPage: noop,
    view: { zoomPercent: 125, onZoomIn: noop, onZoomOut: noop, fit: "width", onFitPage: noop, onFitWidth: noop, onRotate: noop },
    selectActive: true,
    onSelect: noop,
    onClip: noop,
    onTextBox: noop,
    onAddPicture: noop,
    quickColours: ["yellow", "green", "blue", "red", "purple"],
    onQuickColour: noop,
    ...extra,
  } as BarProps;
}

function render(props: BarProps): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(InkBar, props));
  });
  return tree;
}

const byLabel = (tree: ReactTestRenderer, label: string): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.type === "string" && n.props["aria-label"] === label);

test("Select is pressed and no ink tool is while the reader selects text", () => {
  withWindow(new Map(), () => {
    let picked = "";
    const tree = render(readerBar({ onSelect: () => (picked = "select") }));
    assert.equal(byLabel(tree, "Select (V)")[0]!.props["aria-pressed"], true);
    assert.equal(byLabel(tree, "Pen (P)")[0]!.props["aria-pressed"], false);
    act(() => byLabel(tree, "Select (V)")[0]!.props.onClick());
    assert.equal(picked, "select");
    act(() => tree.unmount());
  });
});

test("an armed insert tool shows on the Insert trigger, not on the pen", () => {
  withWindow(new Map(), () => {
    const tree = render(readerBar({ selectActive: false, insertTool: "clip" }));
    assert.equal(tree.root.findByType(InsertMenu).props.active, "clip");
    assert.equal(byLabel(tree, "Insert")[0]!.props["aria-pressed"], true);
    assert.equal(byLabel(tree, "Pen (P)")[0]!.props["aria-pressed"], false);
    act(() => tree.unmount());
  });
});

test("the reader's View menu: no fits while the pen is out", () => {
  withWindow(new Map(), () => {
    const tree = render(
      readerBar({ view: { zoomPercent: 90, onZoomIn: noop, onZoomOut: noop, onRotate: noop } }),
    );
    const view = tree.root.findByType(ViewMenu);
    assert.equal(view.props.onFitPage, undefined);
    assert.equal(view.props.onFitWidth, undefined);
    assert.equal(byLabel(tree, "Zoom, fit and rotate").length, 1);
    // One pair of steppers, inside the zoom control.
    assert.equal(byLabel(tree, "Zoom in").length, 1);
    assert.equal(byLabel(tree, "Zoom out").length, 1);
    act(() => tree.unmount());
  });
});

test("the writing-page switch is a checked menu item that reports a click", () => {
  let clicks = 0;
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(WritingPageItem, { on: true, onChange: () => (clicks += 1) }));
  });
  const item = tree.root.find((n) => n.type === "button" && n.props.role === "menuitemcheckbox");
  assert.equal(item.props["aria-checked"], true);
  act(() => item.props.onClick());
  assert.equal(clicks, 1);
  act(() => tree.unmount());
});

test("the zoom percent is its own trigger, not a square tool", () => {
  withWindow(new Map(), () => {
    const tree = render(readerBar({ view: { zoomPercent: 100, onZoomIn: noop, onZoomOut: noop, onZoomTo: noop } }));
    const trigger = byLabel(tree, "Zoom, fit and rotate")[0]!;
    // `.ink-tool` is a 32px square everywhere, which clipped the percent.
    assert.equal(String(trigger.props.className).split(" ").includes("ink-tool"), false);
    act(() => tree.unmount());
  });
});

test("the zoom presets check the current level and zoom to the one picked", () => {
  const zoomed: number[] = [];
  let closed = 0;
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      createElement(ZoomPresets, { zoomPercent: 100, onZoomTo: (p: number) => zoomed.push(p), onChosen: () => (closed += 1) }),
    );
  });
  const item = (text: string) =>
    tree.root.find((n) => n.props.role === "menuitemradio" && n.findByType("span").children.includes(text));
  assert.equal(item("100%").props["aria-checked"], true);
  assert.equal(item("150%").props["aria-checked"], false);
  act(() => item("150%").props.onClick());
  assert.deepEqual(zoomed, [150]);
  assert.equal(closed, 1);
  act(() => tree.unmount());
});

test("the highlighter offers its own sizes, and picks one", () => {
  const picked: number[] = [];
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      createElement(NibRow, {
        tool: "highlighter",
        width: 3,
        highlighterWidth: 60,
        onWidth: noop,
        onHighlighterWidth: (w: number) => picked.push(w),
      }),
    );
  });
  assert.equal(byLabel(tree, "Pen nib width").length, 0);
  assert.equal(byLabel(tree, "Highlighter 6 mm")[0]!.props["aria-pressed"], true);
  act(() => byLabel(tree, "Highlighter 9 mm")[0]!.props.onClick());
  assert.deepEqual(picked, [90]);
  // The pen keeps its nibs, and a bar that cannot size the highlighter shows those too.
  act(() => tree.update(createElement(NibRow, { tool: "highlighter", width: 3, highlighterWidth: 60, onWidth: noop })));
  assert.equal(byLabel(tree, "Highlighter width").length, 0);
  assert.equal(byLabel(tree, "Pen nib width").length, 1);
  act(() => tree.unmount());
});

test("the page field goes to the typed page, clamped", () => {
  withWindow(new Map(), () => {
    const went: number[] = [];
    const tree = render(readerBar({ onGoToPage: (p) => went.push(p) }));
    const input = tree.root.findByType(PageField).findByType("input");
    act(() => input.props.onChange({ target: { value: "40" } }));
    act(() => input.props.onBlur({ target: { value: "40" } }));
    act(() => input.props.onBlur({ target: { value: "" } }));
    assert.deepEqual(went, [12, 12]);
    assert.equal(tree.root.findByType(PageField).findByType("input").props.value, "3");
    act(() => tree.unmount());
  });
});

test("the page field does not re-render while its props hold (React re-sets type/name per update)", () => {
  const onGoToPage = () => {};
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(StablePageField, { page: 2, pages: 5, onGoToPage }));
  });
  const before = tree.root.findByType("input").props;
  act(() => tree.update(createElement(StablePageField, { page: 2, pages: 5, onGoToPage })));
  assert.equal(tree.root.findByType("input").props, before, "page field re-rendered");
  act(() => tree.update(createElement(StablePageField, { page: 3, pages: 5, onGoToPage })));
  assert.equal(tree.root.findByType("input").props.value, "3");
  act(() => tree.unmount());
});

test("the reader's own quick colours are drawn, not the pen's saved ones", () => {
  const store = new Map([["weaveforge.ink.quick-colours", JSON.stringify(["text", "text", "text", "text", "text"])]]);
  withWindow(store, () => {
    const tree = render(readerBar());
    const quick = tree.root
      .findAll((n) => n.props["aria-label"] === "Quick colours" && typeof n.type === "string")[0]!
      .findAll((n) => n.type === "button")
      .map((n) => n.props["aria-label"]);
    assert.deepEqual(quick, [
      "Ink colour: yellow",
      "Ink colour: green",
      "Ink colour: blue",
      "Ink colour: red",
      "Ink colour: purple",
    ]);
    act(() => tree.unmount());
  });
});

test("a paper the reader cannot mark keeps pages and view, greys tools and Insert", () => {
  withWindow(new Map(), () => {
    const tree = render(readerBar({ readOnly: true }));
    assert.equal(byLabel(tree, "Pen (P)")[0]!.props.disabled, true);
    assert.equal(byLabel(tree, "Select (V)")[0]!.props.disabled, true);
    assert.equal(tree.root.findAllByType(InsertMenu).length, 1, "greyed, not dropped");
    assert.equal(tree.root.findAllByType(PageField).length, 1);
    assert.equal(tree.root.findAllByType(ViewMenu).length, 1);
    assert.equal(byLabel(tree, "Page controls").length, 1);
    act(() => tree.unmount());
  });
});

test("a view-only PDF drops the ink tools; pages, view and find stay", () => {
  withWindow(new Map(), () => {
    const tree = render(readerBar({ readOnly: true, viewOnly: true }));
    assert.equal(byLabel(tree, "Drawing tools").length, 0);
    assert.equal(byLabel(tree, "Pen colour and nib").length, 0);
    assert.equal(byLabel(tree, "Undo").length, 0);
    assert.equal(tree.root.findAllByType(InsertMenu).length, 0);
    assert.equal(byLabel(tree, "Recognise").length, 0);
    assert.equal(tree.root.findAllByType(PageField).length, 1);
    assert.equal(tree.root.findAllByType(ViewMenu).length, 1);
    act(() => tree.unmount());
  });
});

test("two bars share one dock key", () => {
  const store = new Map([["weaveforge.ink.palette-dock", "bottom-right"]]);
  withWindow(store, () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(createElement("div", null, createElement(InkBar, readerBar()), createElement(InkBar, readerBar())));
    });
    const docks = () =>
      tree.root
        .findAll((n) => typeof n.type === "string" && n.props.role === "toolbar")
        .map((n) => n.props["data-dock"] as string);
    assert.deepEqual(docks(), ["bottom-right", "bottom-right"]);
    act(() => tree.root.findAllByType(PaletteDockButton)[0]!.props.onDock("top"));
    assert.equal(store.get("weaveforge.ink.palette-dock"), "top");
    assert.deepEqual(docks(), ["top", "top"]);
    act(() => tree.unmount());
  });
});

test("paletteName reverses paletteHex, and knows no stranger", () => {
  const palette = INK_RENDER_COLOURS;
  for (const name of Object.keys(palette) as (keyof typeof palette)[]) {
    const back = readyCore().paletteName(palette, readyCore().paletteHex(palette, name));
    assert.ok(back !== null);
    assert.equal(readyCore().paletteHex(palette, back), readyCore().paletteHex(palette, name));
  }
  assert.equal(readyCore().paletteName(palette, readyCore().paletteHex(palette, "red").toUpperCase()), readyCore().paletteName(palette, readyCore().paletteHex(palette, "red")));
  assert.equal(readyCore().paletteName(palette, "#010203"), null);
});

const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

test("the Insert menu offers paste and drop only where the page takes them (DA-115)", () => {
  withWindow(new Map(), () => {
    const reader = render(readerBar());
    assert.equal(reader.root.findByType(InsertMenu).props.takesPictureDrops, undefined);
    act(() => reader.unmount());
    const notes = render(readerBar({ onAddPicture: undefined, takesPictureDrops: true }));
    assert.equal(notes.root.findByType(InsertMenu).props.takesPictureDrops, true);
    act(() => notes.unmount());
  });
  // The menu list is portalled, which this renderer cannot open; pin the gate.
  const view = src("../ui/ink-bar-view.tsx");
  assert.match(view, /\{takesPictureDrops \? \(\s*<p className="ink-menu-hint">Or paste an image, or drop one on the page\.<\/p>/);
  assert.equal(view.match(/ink-menu-hint/g)?.length, 1);
});

test("the notes page says it takes pasted and dropped pictures; the reader does not (DA-115)", () => {
  assert.match(src("../ui/ink-host.tsx"), /takesPictureDrops\b/);
  assert.doesNotMatch(src("../../reader/ui/pdf-reader/pdf-reader.tsx"), /takesPictureDrops/);
});

test("the reader's zoom is the note's zoom pill, steps and all", () => {
  withWindow(new Map(), () => {
    const shape = (tree: ReactTestRenderer) => {
      const out = byLabel(tree, "Zoom out")[0]!;
      let pill = out.parent!;
      while (pill.type !== "div") pill = pill.parent!;
      return {
        pill: pill.props.className,
        out: out.props.className,
        into: byLabel(tree, "Zoom in")[0]!.props.className,
        steps: pill.children.length,
      };
    };
    const reader = render(readerBar({ view: { zoomPercent: 100, onZoomIn: noop, onZoomOut: noop, onZoomTo: noop } }));
    const note = render(readerBar({ view: undefined, zoom: 1, onZoom: noop }));
    assert.deepEqual(shape(reader), shape(note));
    assert.equal(shape(note).pill, "ink-page-pill ink-zoom-pill");
    act(() => reader.unmount());
    act(() => note.unmount());
  });
});

test("the note's bar has the reader's page field and view menu (Image #42/#43)", () => {
  withWindow(new Map(), () => {
    const zoomed: number[] = [];
    const tree = render(readerBar({ view: undefined, zoom: 1.25, onZoom: (z) => zoomed.push(z) }));
    assert.equal(tree.root.findAllByType(PageField).length, 1);
    const menu = tree.root.findByType(ViewMenu);
    assert.equal(menu.props.zoomPercent, 125);
    act(() => menu.props.onZoomTo(150));
    act(() => menu.props.onFitWidth());
    assert.deepEqual(zoomed, [1.5, 1]);
    assert.equal(menu.props.fit, "custom");
    act(() => tree.unmount());
  });
  // The note host hands the bar its page jump, so the field shows there too.
  assert.match(src("../ui/ink-host.tsx"), /onGoToPageNumber = useCallback\(\(n: number\) => goToPage\(n - 1\)/);
});

test("the page pill holds the same controls in the note and the reader; Add page sits beside it", () => {
  withWindow(new Map(), () => {
    const pill = (tree: ReactTestRenderer) =>
      tree.root.find((n) => n.type === "div" && n.props.className === "ink-page-pill");
    const reader = render(readerBar());
    const note = render(readerBar({ view: undefined, zoom: 1, onZoom: noop, onAddPage: noop }));
    assert.equal(pill(note).children.length, pill(reader).children.length);
    assert.equal(pill(note).findAll((n) => n.props.label === "Add a blank page").length, 0);
    assert.equal(byLabel(note, "Add a blank page").length > 0, true);
    act(() => reader.unmount());
    act(() => note.unmount());
  });
});

test("pill controls sit 24px tall inside the pill, so the page field has room round it", () => {
  const css = src("../../../app/styles/editor-workspace.css");
  assert.match(css, /:root:root:root \.ink-page-input \{[^}]*height: 24px;[^}]*min-height: 0;/);
  assert.match(css, /:root:root:root \.ink-zoom-pill \.wf-btn \{[^}]*height: 24px;[^}]*font-size: inherit;/);
});

test("both pills leave room round their controls, and the zoom value reads in the pill's own face", () => {
  const css = src("../../../app/styles/editor-workspace.css");
  assert.match(css, /\n\.ink-page-pill \{[^}]*padding: var\(--s1\);/);
  // One weight for the page number and the zoom value: the pill's.
  assert.match(css, /\n\.ink-page-pill \{[^}]*font-weight: 500;/);
  assert.doesNotMatch(css, /\n\.ink-page-count \{[^}]*font-weight/);
  assert.match(css, /:root:root:root \.ink-zoom-pill \.wf-btn \{[^}]*font-family: inherit;/);
});

test("the zoom level holds room for three digits, so zoom in never moves as the number grows", () => {
  const css = src("../../../app/styles/editor-workspace.css");
  // Same-width digits, and a floor that fits "999%" and the caret: 25% and 149% are one width.
  assert.match(css, /:root:root \.ink-zoom-pill \.wf-btn \{[^}]*font-variant-numeric: tabular-nums;/);
  assert.match(css, /:root:root \.ink-zoom-pill \.wf-btn \{[^}]*min-width: calc\(4\.5ch \+ 12px \+ var\(--s5\)\);/);
});

test("on paper the bar's swatches show the paper ink, not the theme's", async () => {
  const { Swatch } = await import("@/components/controls");
  const { PAPER_INK_PALETTE } = await import("@/features/ink/render/resolve-ink-colour");
  withWindow(new Map(), () => {
    const paperText = readyCore().paletteHex(PAPER_INK_PALETTE, "text");
    const tree = render(readerBar({ colour: "text", quickColours: ["text", "green", "blue", "red", "purple"], palette: PAPER_INK_PALETTE }));
    const quick = tree.root.findAll((n) => n.type === Swatch && n.props.label === "Ink colour: text");
    assert.ok(quick.length > 0);
    for (const s of quick) assert.equal(s.props.colour, paperText);
    act(() => tree.unmount());
    const themed = render(readerBar({ colour: "text", quickColours: ["text", "green", "blue", "red", "purple"] }));
    const plain = themed.root.findAll((n) => n.type === Swatch && n.props.label === "Ink colour: text");
    for (const s of plain) assert.match(s.props.colour, /^var\(/);
    act(() => themed.unmount());
  });
});
