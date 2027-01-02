import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  delimitedToLatexTable,
  delimitedToMarkdownTable,
  looksLikeTabularPaste,
} from "@/components/markdown/csv-table-convert";

describe("inline CSV/TSV to Markdown and LaTeX table paste converter", () => {
  it("detects tabular CSV/TSV while ignoring regular prose with commas", () => {
    assert.equal(looksLikeTabularPaste("Model,Val_Loss,Acc\nBaseline,0.42,87.1%\nOurs,0.34,91.2%"), true);
    assert.equal(looksLikeTabularPaste("Method\tScore\nA\t1.5"), true);
    assert.equal(looksLikeTabularPaste("Hello, world.\nThis is a normal paragraph without matching columns."), false);
    assert.equal(looksLikeTabularPaste("| already | markdown |\n| --- | --- |"), false);
  });

  it("converts CSV to Markdown and booktabs LaTeX with auto right-aligned numbers", () => {
    const csv = "Model,Val_Loss,Acc\nBaseline,0.42,87.1%\nOurs,0.34,91.2%";
    const md = delimitedToMarkdownTable(csv);
    assert.match(md, /\| Model \| Val_Loss \| Acc \|/);
    assert.match(md, /\| --- \| ---: \| ---: \|/);
    assert.match(md, /\| Ours \| 0\.34 \| 91\.2% \|/);

    const tex = delimitedToLatexTable(csv, "Main results");
    assert.match(tex, /\\begin\{tabular\}\{lrr\}/);
    assert.match(tex, /Model & Val\\_Loss & Acc \\\\/);
    assert.match(tex, /Ours & 0\.34 & 91\.2\\% \\\\/);
    assert.match(tex, /\\caption\{Main results\}/);
  });
});
