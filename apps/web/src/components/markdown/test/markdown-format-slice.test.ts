/** The formatting action gets only the lines the selection touches, and its offsets map back to the note. */
import assert from "node:assert/strict";
import test from "node:test";
import { sliceForFormat } from "../markdown-format-slice";

test("only the lines the selection touches are sent, with their start offset", () => {
  const doc = "one\ntwo\nthree\nfour";
  const from = doc.indexOf("two");
  const slice = sliceForFormat(doc, [{ from, to: from + 3 }]);
  assert.equal(slice.text, "two");
  assert.equal(slice.start, from);
  assert.deepEqual(slice.ranges, [{ from: 0, to: 3 }]);
});

test("a selection across lines takes every line it crosses, including the first", () => {
  const doc = "alpha\nbeta\ngamma";
  const slice = sliceForFormat(doc, [{ from: 2, to: 8 }]);
  assert.equal(slice.text, "alpha\nbeta");
  assert.equal(slice.start, 0);
  assert.deepEqual(slice.ranges, [{ from: 2, to: 8 }]);
});

test("offsets come back into the note: a result edit is moved by the slice start", () => {
  const doc = "one\ntwo\nthree";
  const slice = sliceForFormat(doc, [{ from: 4, to: 7 }]);
  const back = slice.toNote({ from: 0, to: 3, insert: "**two**" });
  assert.deepEqual(back, { from: 4, to: 7, insert: "**two**" });
});

test("several ranges share one slice and keep their own positions", () => {
  const doc = "a\nb\nc\nd";
  const slice = sliceForFormat(doc, [
    { from: 0, to: 0 },
    { from: 2, to: 3 },
  ]);
  assert.equal(slice.text, "a\nb");
  assert.deepEqual(slice.ranges, [
    { from: 0, to: 0 },
    { from: 2, to: 3 },
  ]);
});

test("a selection inside a fenced code block takes the whole fence, opening and closing lines included", () => {
  const doc = "before\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nafter";
  const from = doc.indexOf("const b");
  const slice = sliceForFormat(doc, [{ from, to: from + 5 }]);
  assert.equal(slice.text, "```ts\nconst a = 1;\n\nconst b = 2;\n```");
  assert.equal(slice.start, doc.indexOf("```ts"));
  assert.deepEqual(slice.ranges, [{ from: from - slice.start, to: from - slice.start + 5 }]);
});

test("an unclosed fence runs to the end of the note", () => {
  const doc = "x\n\n~~~\ncode\n\nmore code";
  const from = doc.indexOf("more");
  const slice = sliceForFormat(doc, [{ from, to: from }]);
  assert.equal(slice.text, "~~~\ncode\n\nmore code");
});

test("a fence earlier in the note that is closed does not swallow later text", () => {
  const doc = "```\ncode\n```\n\nplain words\n\nend";
  const from = doc.indexOf("plain");
  const slice = sliceForFormat(doc, [{ from, to: from + 5 }]);
  assert.equal(slice.text, "plain words");
});

test("a selection in a loose list takes every item of the list, across its blank lines", () => {
  const doc = "lead\n\n1. one\n\n2. two\n   more of two\n\n3. three\n\ntail";
  const from = doc.indexOf("two");
  const slice = sliceForFormat(doc, [{ from, to: from + 3 }]);
  assert.equal(slice.text, "1. one\n\n2. two\n   more of two\n\n3. three");
  assert.equal(slice.start, doc.indexOf("1. one"));
});

test("a bullet list and a paragraph right after a blank line stay apart", () => {
  const doc = "- a\n- b\n\nnot a list";
  const from = doc.indexOf("not");
  const slice = sliceForFormat(doc, [{ from, to: from + 3 }]);
  assert.equal(slice.text, "not a list");
});

test("an edit and the result ranges map back to note offsets for a block slice", () => {
  const doc = "top\n\nalpha\nbeta";
  const from = doc.indexOf("beta");
  const slice = sliceForFormat(doc, [{ from, to: from + 4 }]);
  const local = from - slice.start;
  assert.deepEqual(slice.toNote({ from: local, to: local + 4, insert: "**beta**" }), {
    from,
    to: from + 4,
    insert: "**beta**",
  });
  assert.deepEqual(slice.rangeToNote({ from: local, to: local + 8 }), { from, to: from + 8 });
});
