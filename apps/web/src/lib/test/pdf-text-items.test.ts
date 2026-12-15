import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTextItems, pdfFontFamily, type PdfGlyph } from "../pdf-text-items";

/** Upright glyphs of `size` pt, each `advance` em wide, from (x, y); a space only moves the pen. */
function line(text: string, x: number, y: number, size = 10, advance = 0.5, font = "Helvetica"): PdfGlyph[] {
  return [...text].map((ch, k) => {
    const gx = x + k * advance * size;
    return { ch, fontName: font, fontSize: size, fontFamily: "sans-serif", matrix: [1, 0, 0, 1], x: gx, y, endX: gx + advance * size, endY: y };
  });
}

const strs = (glyphs: PdfGlyph[]) => buildTextItems(glyphs).map((i) => i.str);

test("a line's words make one run, its spaces kept", () => {
  assert.deepEqual(strs(line("two words", 0, 100)), ["two words"]);
});

test("a word space PDF draws as a gap, not a glyph, becomes a space in the run", () => {
  // "ab" then "cd" 3 pt on: 0.3 em, inside pdf.js's word-space band.
  assert.deepEqual(strs([...line("ab", 0, 100), ...line("cd", 13, 100)]), ["ab cd"]);
});

test("kerning within tracking adds nothing", () => {
  assert.deepEqual(strs([...line("ab", 0, 100), ...line("cd", 10.5, 100)]), ["abcd"]);
});

test("a gap wider than a word space ends the run with a space item", () => {
  const items = buildTextItems([...line("ab", 0, 100), ...line("cd", 50, 100)]);
  assert.deepEqual(items.map((i) => i.str), ["ab", " ", "cd"]);
  assert.equal(items[1]!.width, 40);
  assert.deepEqual(items[1]!.transform, [10, 0, 0, 10, 10, 100]);
});

test("a new line ends the run with hasEOL", () => {
  const items = buildTextItems([...line("one", 0, 100), ...line("two", 0, 88)]);
  assert.deepEqual(items.map((i) => [i.str, !!i.hasEOL]), [["one", true], ["two", false]]);
  assert.deepEqual(items[0]!.transform, [10, 0, 0, 10, 0, 100]);
  assert.equal(items[0]!.width, 15);
  assert.equal(items[0]!.height, 10);
});

test("a superscript a quarter line up ends the run without a line end", () => {
  const items = buildTextItems([...line("x", 0, 100), ...line("2", 5, 103)]);
  assert.deepEqual(items.map((i) => [i.str, !!i.hasEOL]), [["x", false], ["2", false]]);
});

test("a font change starts a new run", () => {
  assert.deepEqual(strs([...line("ab", 0, 100), ...line("cd", 10, 100, 10, 0.5, "Times-Bold")]), ["ab", "cd"]);
});

test("ligatures read as their letters", () => {
  assert.deepEqual(strs(line("ﬁx", 0, 100)), ["fix"]);
});

test("letters PDFium reads at one origin, as a ligature's, stay one run of the ligature's width", () => {
  const [f, i] = line("fi", 0, 100);
  const items = buildTextItems([{ ...f!, endX: 8 }, { ...i!, x: 0, endX: 8 }, ...line("x", 8, 100)]);
  assert.deepEqual(items.map((it) => [it.str, it.width]), [["fix", 13]]);
});

test("a run in a scaled text matrix measures its width in page units", () => {
  const glyphs: PdfGlyph[] = [...line("ab", 0, 100)].map((g) => ({ ...g, matrix: [2, 0, 0, 2], endX: g.x + 10 }));
  glyphs[1] = { ...glyphs[1]!, x: 10, endX: 20 };
  const [run] = buildTextItems(glyphs);
  assert.deepEqual(run!.transform, [20, 0, 0, 20, 0, 100]);
  assert.equal(run!.width, 20);
  assert.equal(run!.height, 20);
});

test("pdfFontFamily follows the font's flags, then pdf.js's serif names", () => {
  assert.equal(pdfFontFamily("Courier", 1 | 32), "monospace");
  assert.equal(pdfFontFamily("ABCDEF+CMR10", 4 | 524288), "sans-serif");
  assert.equal(pdfFontFamily("Anything", 2), "serif");
  assert.equal(pdfFontFamily("Times-Roman", 32), "serif");
  assert.equal(pdfFontFamily("ABCDEF+Georgia,Bold", 32), "serif");
  assert.equal(pdfFontFamily("Helvetica", 32), "sans-serif");
});
