/**
 * One mode control for a document, on every screen that shows one: Text · Ink,
 * then Preview. Read is gone; its job is Preview, beside the editor. There is
 * no PDF mode: a PDF is read and inked in one place, so it is Ink.
 * A mode a document cannot take is greyed, not hidden, so the toolbar keeps its
 * shape from one document to the next.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";

import { DocumentModeSwitch, DocumentViewToggles, canSplit, modeOptions, previewSideSection } from "../document-mode-switch";
import { PreviewIcon } from "../view-icons";
import {
  MD_SPLIT_KEY,
  readMdSplitSide,
  setMdPreviewMode,
  subscribeMdPreviewMode,
  mdPreviewSnapshot,
  setMdSplitSide,
} from "@/lib/hooks/use-md-preview-mode";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

function withStorage<T>(run: (store: Map<string, string>) => T): T {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  };
  try {
    return run(store);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
}

test("every text document offers Text and Ink; one without ink greys Ink rather than hiding it", () => {
  const shape = (modes: Parameters<typeof modeOptions>[0]) =>
    modeOptions(modes).map((o) => `${o.ariaLabel}${o.disabled ? " (off)" : ""}`);
  assert.deepEqual(shape(["edit", "ink"]), ["Text", "Ink"]);
  assert.deepEqual(shape(["edit"]), ["Text", "Ink (off)"]);
  // A PDF is Ink only: the same two segments, Text greyed, so nothing jumps.
  assert.deepEqual(shape(["ink"]), ["Text (off)", "Ink"]);
  for (const o of modeOptions(["edit", "ink"])) assert.ok(o.title.length > 0, `${o.value} has a hint`);
});

test("Text and Ink are icons, not words: each named for screen readers and the hover tip", () => {
  const html = renderToStaticMarkup(<DocumentModeSwitch modes={["edit", "ink"]} mode="edit" onMode={() => {}} />);
  for (const name of ["Text", "Ink"]) {
    const tag = html.match(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>(.*?)</button>`));
    assert.ok(tag, `${name} is named`);
    assert.match(tag[1] ?? "", /^<svg/, `${name} shows an icon`);
  }
  assert.doesNotMatch(html, />(Text|Ink)</);
});

test("Text and Ink are plain icon buttons like the toolbar's, not boxed segments", () => {
  const html = renderToStaticMarkup(<DocumentModeSwitch modes={["edit", "ink"]} mode="edit" onMode={() => {}} />);
  assert.match(html, /role="group" aria-label="Mode"/);
  assert.doesNotMatch(html, /wf-seg/);
  for (const name of ["Text", "Ink"]) assert.match(html, new RegExp(`<button[^>]*class="wf-btn wf-icon wf-sm"[^>]*aria-label="${name}"|<button[^>]*aria-label="${name}"[^>]*class="wf-btn wf-icon wf-sm"`));
  // The current mode, and an open Preview, show as an accent-coloured icon.
  const css = read("app/styles/buttons.css");
  assert.match(css, /:root:root \.wf-btn\.wf-icon\[aria-pressed="true"\] \{ color: var\(--accent\); \}/);
});

test("Ink does not look like edit, Text is not a bare T, Preview shows the split side", () => {
  const html = renderToStaticMarkup(<DocumentModeSwitch modes={["edit", "ink"]} mode="edit" onMode={() => {}} />);
  const icon = (name: string) => html.match(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>(.*?)</button>`))?.[1] ?? "";
  // The pen tool's pencil path and the T glyph's crossbar read as "edit" and "font".
  assert.doesNotMatch(icon("Ink"), /M17 3a2\.85/, "Ink is not the pencil");
  assert.doesNotMatch(icon("Text"), /M4 7V4h16v3/, "Text is not the T glyph");
  assert.notEqual(icon("Ink"), icon("Text"));
  withStorage(() => {
    setMdSplitSide("side");
    const beside = renderToStaticMarkup(<DocumentViewToggles mode="edit" />);
    assert.match(beside, /aria-label="Preview"[^>]*>.*M12 4v16/, "beside: a vertical divider");
    setMdSplitSide("below");
    const below = renderToStaticMarkup(<DocumentViewToggles mode="edit" />);
    assert.match(below, /aria-label="Preview"[^>]*>.*M3 12h18/, "below: a horizontal divider");
  });
});

test("the note toolbar leaves room for the first button's focus ring", () => {
  const rule = read("app/styles/entity-detail.css").match(/\.document-toolbar \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /overflow: hidden/);
  const side = Number(rule.match(/padding: \S+ (\d+)px;/)?.[1] ?? 0);
  // The widest ring: CRT's 3px dashed outline at a 4px offset.
  assert.ok(side >= 7, `side padding ${side}px is narrower than the 7px ring, so overflow clips it`);
});

test("the editor path row sits above the tabs and editor, so its focus ring is not painted over", () => {
  const rule = read("app/styles/editor-workspace.css").match(/\.pane-crumbs \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /position: relative;/);
  assert.ok(Number(rule.match(/z-index: (\d+);/)?.[1] ?? 0) >= 1, "the path row has no z-index");
});

test("there is no Read mode any more", () => {
  for (const modes of [["edit", "ink"], ["edit"], ["ink"]] as const) {
    assert.ok(!modeOptions(modes).some((o) => /read/i.test(o.ariaLabel)));
  }
});

test("Split is only for Text: a sheet or a PDF has no Markdown to preview", () => {
  assert.equal(canSplit("edit"), true);
  assert.equal(canSplit("ink"), false);
});

test("the split side is remembered apart from whether the preview is on", () =>
  withStorage((store) => {
    assert.equal(readMdSplitSide(), "side", "beside is the default");
    setMdPreviewMode("below");
    setMdPreviewMode("off");
    assert.equal(readMdSplitSide(), "below", "turning Split off forgot its side");
    setMdSplitSide("side");
    assert.equal(store.get(MD_SPLIT_KEY), "side");
    assert.equal(mdPreviewSnapshot(), "off", "choosing a side while off turned Split on");
  }));

test("every editor and the header switch share one preview choice", () =>
  withStorage(() => {
    let heard = 0;
    const stop = subscribeMdPreviewMode(() => heard++);
    setMdPreviewMode("side");
    assert.equal(mdPreviewSnapshot(), "side");
    setMdSplitSide("below");
    assert.equal(mdPreviewSnapshot(), "below", "a new side applies to an open split");
    stop();
    setMdPreviewMode("off");
    assert.equal(heard, 2);
  }));

test("the mode switch holds only the modes; Preview is a view toggle of its own", () => {
  const modes = renderToStaticMarkup(<DocumentModeSwitch modes={["edit", "ink"]} mode="edit" onMode={() => {}} />);
  assert.match(modes, /aria-label="Mode"/);
  assert.doesNotMatch(modes, /Preview|Visual editing|Split options/);
  const on = renderToStaticMarkup(<DocumentViewToggles mode="edit" />);
  const previewBtn = (html: string) => html.match(/<button[^>]*aria-label="Preview"[^>]*>(.*?)<\/button>/);
  const btn = previewBtn(on);
  assert.ok(btn, "Preview is a named button");
  assert.match(btn[0], /aria-pressed="false"/);
  assert.match(btn[1] ?? "", /^<svg/, "Preview is an icon, not a word");
  assert.doesNotMatch(on, />Preview</);
  assert.doesNotMatch(on, />Read</);
  const ink = renderToStaticMarkup(<DocumentViewToggles mode="ink" />);
  assert.match(previewBtn(ink)?.[0] ?? "", /disabled=""/, "Preview greys out on the sheet");
  const noInk = renderToStaticMarkup(<DocumentModeSwitch modes={["edit"]} mode="edit" onMode={() => {}} />);
  assert.match(noInk, /<button[^>]*aria-label="Ink"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Ink"/, "Ink is greyed, not gone");
  const preview = read("features/editor-workspace/ui/md-live-preview.tsx");
  assert.doesNotMatch(preview, /<SegmentedControl|"Live preview"|PreviewToggle/);
  assert.doesNotMatch(read("app/styles/editor-workspace.css"), /\.md-live-choice\b/);
});

test("on a page the Preview side lives in the bar's one More, not a second ⋯", () => {
  assert.doesNotMatch(read("components/document-mode-switch.tsx"), /<CardMenu\b/);
  withStorage(() => {
    setMdPreviewMode("off");
    assert.equal(previewSideSection("edit", "off"), undefined, "no side to pick while Preview is off");
    assert.equal(previewSideSection("ink", "below"), undefined, "the sheet has no Preview");
    const section = previewSideSection("edit", "below");
    assert.deepEqual(section?.items.map((i) => [i.label, i.checked]), [["Preview beside", false], ["Preview below", true]]);
  });
});

test("each note page puts Preview and Visual at the bar's end and the side in More", () => {
  for (const rel of ["features/papers/ui/paper-note.tsx", "features/report/ui/section-note.tsx", "features/vault/ui/vault-screen/page-editor.tsx"]) {
    const code = read(rel);
    assert.match(code, /end=\{[\s\S]*?<DocumentViewToggles/, `${rel}: Preview and Visual at the end`);
    assert.match(code, /usePreviewSideSection\(/, `${rel}: the side in More`);
    assert.doesNotMatch(code, /<DocumentModeSwitch[^>]*(visual|onVisual)=/, `${rel}: no view toggles in the mode switch`);
  }
});

test("the page number has no field box, like the zoom value beside it", () => {
  // The bold themes' input border beat .ink-page-input { border: 0 }, so the
  // page switcher showed a boxed field the zoom pill does not have.
  const css = readFileSync(fileURLToPath(new URL("../../app/styles/editor-workspace.css", import.meta.url)), "utf8");
  assert.match(css, /:root:root:root \.ink-page-input \{ border: 0; \}/);
});

test("Visual editing is a Text-only toggle that shows whether Live Preview is on", () =>
  withStorage(() => {
    const on = renderToStaticMarkup(<DocumentViewToggles mode="edit" split={false} visual={true} onVisual={() => {}} />);
    const btn = on.match(/<button[^>]*aria-label="Visual editing"[^>]*>/);
    assert.ok(btn, "Visual editing is a named button");
    assert.match(btn[0], /aria-pressed="true"/);
  }));

test("Visual editing does not wear the toolbar Preview's eye: one icon, one meaning", () =>
  withStorage(() => {
    const on = renderToStaticMarkup(<DocumentViewToggles mode="edit" split={false} visual={true} onVisual={() => {}} />);
    const visual = on.match(/aria-label="Visual editing"[^>]*>([\s\S]*?)<\/button>/);
    assert.ok(visual);
    // An eye is the almond outline with a pupil, whatever the exact numbers.
    assert.match(renderToStaticMarkup(<PreviewIcon />), /M2 12s3\.\d-7/);
    assert.doesNotMatch(visual[1] ?? "", /M2 12s3\.\d-7/);
  }));

test("Visual editing is hidden on Ink, where there is no Markdown text to edit", () =>
  withStorage(() => {
    const ink = renderToStaticMarkup(<DocumentViewToggles mode="ink" split={false} visual={true} onVisual={() => {}} />);
    assert.doesNotMatch(ink, /Visual editing/);
  }));

test("Visual editing is only shown when the caller passes onVisual", () =>
  withStorage(() => {
    const none = renderToStaticMarkup(<DocumentViewToggles mode="edit" split={false} />);
    assert.doesNotMatch(none, /Visual editing/);
  }));
