import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Paper, ReportSection } from "@weaveforge/core";
import { auditSubmissionReadiness, buildVenueLatexTemplate } from "../application/submission-readiness";

describe("submission readiness and venue templates", () => {
  const sections: ReportSection[] = [
    {
      id: "s1",
      title: "Introduction",
      sectionNo: "1",
      status: "drafting",
      wordCount: 200,
      targetWords: 1000,
      sortOrder: 0,
      notes: "We build on [[Attention Is All You Need]] and [[Missing Paper]].",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "s2",
      title: "Conclusion",
      sectionNo: "5",
      status: "not_started",
      wordCount: 0,
      sortOrder: 1,
      notes: "",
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
      status: "read",
      tags: [],
      metadata: {},
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];

  it("audits empty sections, target word counts, unresolved citations, and missing metadata", () => {
    const report = auditSubmissionReadiness(sections, papers);
    assert.equal(report.sectionCount, 2);
    assert.equal(report.citedCount, 1);
    assert.ok(report.findings.some((f) => f.severity === "blocker" && f.message.includes("Conclusion")));
    assert.ok(report.findings.some((f) => f.category === "citations" && f.message.includes("Missing Paper")));
    assert.ok(report.findings.some((f) => f.category === "metadata" && f.message.includes("venue")));
  });

  it("generates NeurIPS and IEEE venue LaTeX templates", () => {
    const neurips = buildVenueLatexTemplate("neurips", "My Paper", sections);
    assert.match(neurips, /\\usepackage\[preprint\]\{neurips_2026\}/);
    assert.match(neurips, /\\section\{Introduction\}/);

    const ieee = buildVenueLatexTemplate("ieee", "My Paper", sections);
    assert.match(ieee, /\\documentclass\[conference\]\{IEEEtran\}/);
    assert.match(ieee, /\\bibliographystyle\{IEEEtran\}/);
  });

  it("recognizes derived cite keys and arXiv IDs without false-positive unresolved warnings", () => {
    const libPapers: Paper[] = [
      {
        id: "p1",
        title: "Attention Is All You Need",
        authors: ["Ashish Vaswani"],
        year: 2017,
        venue: "NeurIPS",
        arxivId: "1706.03762",
        status: "read",
        tags: [],
        metadata: {},
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const libSections: ReportSection[] = [
      {
        id: "s-cite",
        title: "Method",
        sectionNo: "2",
        status: "drafting",
        wordCount: 300,
        sortOrder: 0,
        notes: "We cite \\cite{vaswani2017} and [@1706.03762].",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const report = auditSubmissionReadiness(libSections, libPapers);
    assert.equal(report.findings.filter((f) => f.category === "citations").length, 0);
  });

  it("converts Markdown sections to LaTeX while keeping LaTeX sections verbatim in buildVenueLatexTemplate", () => {
    const mixedSections: ReportSection[] = [
      {
        id: "s-md",
        title: "Background",
        sectionNo: "1",
        status: "drafting",
        wordCount: 20,
        sortOrder: 0,
        notes: "We use **bold** and $a * b * c$.",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "s-tex",
        title: "Method",
        sectionNo: "2",
        status: "drafting",
        wordCount: 20,
        sortOrder: 1,
        notes: "\\subsection{Loss}\nWe minimize \\textbf{L2} loss \\cite{vaswani2017}.",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const tex = buildVenueLatexTemplate("neurips", "Test & Paper", mixedSections);
    assert.ok(tex.includes("\\title{Test \\& Paper}"), tex);
    assert.ok(tex.includes("We use \\textbf{bold} and $a * b * c$."), tex);
    assert.ok(tex.includes("\\subsection{Loss}\nWe minimize \\textbf{L2} loss \\cite{vaswani2017}."), tex);
  });
});
