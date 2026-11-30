import assert from "node:assert/strict";
import test from "node:test";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { markdownVisual, visualDecorations, visualRanges } from "@/components/markdown/markdown-visual";

function stateOf(doc: string, cursor: "start" | "end" | number = "end"): EditorState {
  const at = cursor === "start" ? 0 : cursor === "end" ? doc.length : cursor;
  return EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [markdown({ base: markdownLanguage })],
  });
}

function hidden(state: EditorState): string[] {
  return visualRanges(state)
    .filter((r) => r.kind === "hide")
    .map((r) => state.doc.sliceString(r.from, r.to));
}

test("heading and inline marks are styled; off-cursor line keeps only its heading mark hidden", () => {
  const doc = "# Title\n\nbody **bold** and _it_";
  const state = stateOf(doc, "end");
  const ranges = visualRanges(state);

  assert.deepEqual(hidden(state), ["# "]);
  const lines = ranges.filter((r) => r.kind === "line");
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.from, 0);
  assert.equal(lines[0]?.cls, "cm-mdv-h1");

  const strong = ranges.find((r) => r.kind === "mark" && r.cls === "cm-mdv-strong");
  assert.ok(strong);
  assert.equal(state.doc.sliceString(strong.from, strong.to), "**bold**");
});

test("cursor on the heading line leaves its marks visible and hides the inline marks elsewhere", () => {
  const doc = "# Title\n\nbody **bold** and _it_";
  const state = stateOf(doc, "start");

  assert.deepEqual(hidden(state), ["**", "**", "_", "_"]);
});

test("link brackets and URL are hidden, link text is not", () => {
  const state = stateOf("see [x](http://a.b) end\n\nz", "end");

  const text = hidden(state);
  assert.equal(text.join(""), "[](http://a.b)");
  assert.equal(text.includes("x"), false);
});

test("a leading frontmatter block is left raw", () => {
  const doc = "---\ntitle: # no\n---\n# H\nq";
  const state = stateOf(doc, "end");
  const headingAt = doc.indexOf("# H");

  const ranges = visualRanges(state);
  assert.ok(ranges.every((r) => r.from >= headingAt));
  assert.ok(hidden(state).includes("# "));
});

test("nothing is hidden inside a fenced code block", () => {
  const state = stateOf("```\n`x`\n```\nq", "end");

  assert.deepEqual(hidden(state), []);
});

test("visual mode never changes the document bytes or edit result", () => {
  const doc = "# Title\n\nbody **bold**";
  const plain = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const visual = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), markdownVisual()],
  });

  assert.equal(visual.doc.toString(), doc);
  const edit = { changes: { from: 2, insert: "a" } };
  assert.equal(visual.update(edit).state.doc.toString(), plain.update(edit).state.doc.toString());
});

test("a heading that starts with a link builds one decoration set (line, mark and hide at one spot)", () => {
  const state = stateOf("# [a](http://b) **c** `d`\n\ntext", "end");
  const set = visualDecorations(state);
  let count = 0;
  set.between(0, state.doc.length, () => {
    count++;
  });
  assert.equal(count, visualRanges(state).length);
});

test("only the visible ranges get decorations, and a node spanning two of them is decorated once", () => {
  const filler = "plain line\n".repeat(200);
  const doc = `# Top\n\n${filler}\n# Far\n\n**bold\nstill bold**\n`;
  const state = stateOf(doc, "start");
  const far = doc.indexOf("# Far");
  const bold = doc.indexOf("**bold");
  const shown = visualRanges(state, [
    { from: 0, to: 10 },
    { from: bold, to: bold + 3 },
    { from: bold + 8, to: doc.length },
  ]);

  assert.ok(shown.every((r) => r.from !== far), "a heading outside the ranges is not decorated");
  assert.equal(shown.filter((r) => r.cls === "cm-mdv-strong").length, 1, "the bold run is marked once");
  assert.ok(visualRanges(state).some((r) => r.from === far), "with no ranges the whole document is decorated");
});
