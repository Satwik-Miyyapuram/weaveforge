import assert from "node:assert/strict";
import test from "node:test";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inlineHtmlSpans, inlineMathSpans, markdownVisual, visualBlocks, visualDecorations, visualRanges } from "@/components/markdown/markdown-visual";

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

test("a [[wikilink]] hides both bracket pairs, and an alias hides the target", () => {
  const state = stateOf("see [[Some Note]] and [[Other|shown]] end\n\nz", "end");

  assert.deepEqual(hidden(state), ["[[", "]]", "[[Other|", "]]"]);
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

function blocks(state: EditorState): string[] {
  return visualBlocks(state).map((b) => state.doc.sliceString(b.from, b.to));
}

test("a pipe table off the cursor becomes one rendered block; with the cursor in it, it stays raw", () => {
  const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";
  const doc = `intro\n\n${table}\n\nafter`;

  assert.deepEqual(blocks(stateOf(doc, "end")), [table]);
  assert.deepEqual(blocks(stateOf(doc, doc.indexOf("| 1"))), []);
});

test("display maths off the cursor becomes a rendered block, alone or across lines", () => {
  const multi = "$$\nE = mc^2\n$$";
  const single = "$$a^2 + b^2$$";
  const doc = `${multi}\n\ntext\n\n${single}\n\nend`;

  assert.deepEqual(blocks(stateOf(doc, "end")), [multi, single]);
  assert.deepEqual(blocks(stateOf(doc, doc.indexOf("E ="))), [single]);
});

test("display maths inside a fenced code block stays raw", () => {
  assert.deepEqual(blocks(stateOf("```\n$$\nx\n$$\n```\n\nq", "end")), []);
});

test("inline maths follows the preview's rules: $5 and $10 are prices, \\( \\) and $$ $$ are maths", () => {
  const spans = (text: string) => inlineMathSpans(text).map((s) => text.slice(s.from, s.to));
  assert.deepEqual(spans("area $x^2$ here"), ["$x^2$"]);
  assert.deepEqual(spans("costs $5 and $10"), []);
  assert.deepEqual(spans("a \\(y\\) and $$z$$ b"), ["\\(y\\)", "$$z$$"]);
  assert.deepEqual(spans("escaped \\$x$ no"), []);
  assert.deepEqual(spans("f\\(x\\) glued to text is an escaped bracket"), []);
});

test("inline maths off the cursor line is replaced; on the cursor line or in code it is not", () => {
  const doc = "see $x^2$ and `$y$`\n\nlast";
  const maths = (state: EditorState) =>
    visualRanges(state)
      .filter((r) => r.kind === "math")
      .map((r) => state.doc.sliceString(r.from, r.to));

  assert.deepEqual(maths(stateOf(doc, "end")), ["$x^2$"]);
  assert.deepEqual(maths(stateOf(doc, "start")), []);
});

test("Live Preview styles apply in every Markdown editor, not only the field editor", () => {
  const css = readFileSync(fileURLToPath(new URL("../../../app/styles/markdown.css", import.meta.url)), "utf8");
  assert.match(css, /^\.cm-md-visual \.cm-mdv-h1 \{/m);
  assert.doesNotMatch(css, /\.markdown-code-editor \.cm-md-visual/);
});

test("inline HTML spans: paired tags on one line and void tags, not comparisons or autolinks", () => {
  const spans = (t: string) => inlineHtmlSpans(t).map((s) => t.slice(s.from, s.to));
  assert.deepEqual(spans("press <kbd>Ctrl</kbd> and <br> then <span style=\"x\">a <b>b</b></span>"), [
    "<kbd>Ctrl</kbd>",
    "<br>",
    '<span style="x">a <b>b</b></span>',
  ]);
  assert.deepEqual(spans("a < b > c <https://x.y> `<kbd>x</kbd>` <b>open"), []);
});

test("an HTML block off the cursor renders as a block; on the cursor it shows source", () => {
  const doc = "<details>\n<summary>More</summary>\nbody\n</details>\n\ntext";
  const off = visualBlocks(stateOf(doc, "end")).map((b) => doc.slice(b.from, b.to));
  assert.deepEqual(off, ["<details>\n<summary>More</summary>\nbody\n</details>"]);
  assert.deepEqual(visualBlocks(stateOf(doc, 3)), []);
});
