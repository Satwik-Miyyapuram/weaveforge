import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Paper, PaperFieldDef } from "@weaveforge/core";
import { escapeLatexCell, extractionLatex, matrixCsv, matrixMarkdown } from "../application/extraction-latex";
import type { ExtractionRow } from "../application/parts";

const sampleRow: ExtractionRow = {
  paper: {
    id: "p1",
    title: "β-VAE & Friends: 100% Disentangled_Latents",
    authors: ["Irina Higgins", "Loic Matthey"],
    year: 2017,
    venue: "ICLR",
    status: "read",
  } as Paper,
  values: new Map([["f1", "VAE"]]),
};

const defs: PaperFieldDef[] = [
  { id: "f1", name: "Method", kind: "text", options: [], sortOrder: 0 } as unknown as PaperFieldDef,
];

describe("lit-review matrix LaTeX/MD/CSV export", () => {
  it("escapes LaTeX special characters cleanly in a single pass", () => {
    assert.equal(escapeLatexCell("A & B 50% _x #1 $y"), "A \\& B 50\\% \\_x \\#1 \\$y");
    assert.equal(escapeLatexCell("line1\\alpha\nline2"), "line1\\textbackslash{}alpha line2");
  });

  it("renders a booktabs LaTeX table with authors, venue, and custom fields", () => {
    const tex = extractionLatex([sampleRow], defs, ["title", "authors", "venue", "year", "field:f1"], "Core Baselines");
    assert.match(tex, /\\begin\{tabular\}\{lllrl\}/);
    assert.match(tex, /\\toprule/);
    assert.match(tex, /Title & Authors & Venue & Year & Method \\\\/);
    assert.match(tex, /Irina Higgins, Loic Matthey & ICLR & 2017 & VAE \\\\/);
    assert.match(tex, /\\caption\{Core Baselines\}/);
    assert.match(tex, /\\label\{tab:core-baselines\}/);
  });

  it("renders Markdown and CSV with Authors and Venue", () => {
    const md = matrixMarkdown([sampleRow], defs, ["title", "authors", "venue"]);
    assert.match(md, /\| Title \| Authors \| Venue \|/);
    assert.match(md, /Irina Higgins, Loic Matthey \| ICLR \|/);
    const csv = matrixCsv([sampleRow], defs, ["title", "authors", "venue"]);
    assert.match(csv, /"Irina Higgins, Loic Matthey",ICLR/);
  });
});
