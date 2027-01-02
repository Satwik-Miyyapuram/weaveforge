import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Experiment, Paper, ReportSection } from "@weaveforge/core";
import { buildShareableResearchBundleHtml } from "../application/research-bundle-html";

describe("shareable read-only HTML research bundle", () => {
  it("builds a self-contained HTML document with TOC, sections, experiments, and cited IEEE references", () => {
    const sections: ReportSection[] = [
      {
        id: "s1",
        title: "Introduction",
        sectionNo: "1",
        status: "drafting",
        wordCount: 42,
        sortOrder: 0,
        notes: "Transformers [[Attention Is All You Need]] changed sequence modeling.",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const papers: Paper[] = [
      {
        id: "p1",
        title: "Attention Is All You Need",
        authors: ["Ashish Vaswani"],
        year: 2017,
        venue: "NeurIPS",
        status: "read",
        tags: [],
        metadata: {},
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const experiments: Experiment[] = [
      {
        id: "e1",
        name: "beta-4",
        status: "done",
        config: {},
        artifacts: [],
        metrics: { val_loss: 0.34 },
        createdAt: "2026-01-01T00:00:00Z",
      },
    ];
    const html = buildShareableResearchBundleHtml({
      projectTitle: "MSc Thesis",
      sections,
      papers,
      experiments,
      bibtexText: "@inproceedings{vaswani2017, title={Attention Is All You Need}}",
      generatedAt: "2027-01-01T00:00:00Z",
    });

    assert.match(html, /<!doctype html>/);
    assert.match(html, /MSc Thesis/);
    assert.match(html, /1 Introduction/);
    assert.match(html, /Experiments \(1 runs\)/);
    assert.match(html, /References \(1\)/);
    assert.match(html, /A\. Vaswani, &quot;Attention Is All You Need,&quot; NeurIPS, 2017\./);
    assert.match(html, /BibTeX \(1 entries\)/);
  });

  it("renders LaTeX-mode sections cleanly instead of raw LaTeX commands", () => {
    const sections: ReportSection[] = [
      {
        id: "s-latex",
        title: "Method",
        sectionNo: "2",
        status: "drafting",
        wordCount: 20,
        sortOrder: 0,
        notes: "\\subsection{Architecture}\nWe train a \\textbf{deep} model \\cite{vaswani2017}.",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const html = buildShareableResearchBundleHtml({
      projectTitle: "LaTeX Bundle",
      sections,
      papers: [],
    });
    assert.match(html, /<h4>Architecture<\/h4>/);
    assert.match(html, /<strong>deep<\/strong>/);
    assert.ok(!html.includes("\\textbf{"), html);
    assert.ok(!html.includes("\\subsection{"), html);
  });
});
