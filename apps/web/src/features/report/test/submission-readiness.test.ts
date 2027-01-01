import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Paper, ReportSection } from "@weaveforge/core";
import { auditSubmissionReadiness, buildVenueLatexTemplate } from "../application/submission-readiness";
import { exportRebuttalLetter } from "../application/rebuttal-tracker";

describe("submission readiness, venue templates, and rebuttal tracker", () => {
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

  it("exports rebuttal responses in Markdown and LaTeX", () => {
    const items = [
      {
        id: "r1",
        reviewer: "Reviewer 1",
        code: "R1.1",
        comment: "Please add an ablation on beta.",
        response: "Added Table 2 in Section 4.",
        status: "addressed" as const,
        linkedSectionId: "s1",
        updatedAt: "2027-01-01T00:00:00Z",
      },
    ];
    const titles = new Map([["s1", "1 Introduction"]]);
    const md = exportRebuttalLetter(items, "markdown", titles);
    assert.match(md, /# Response to Reviewers/);
    assert.match(md, /### R1\.1 \(addressed\)/);
    assert.match(md, /Added Table 2 in Section 4\./);

    const tex = exportRebuttalLetter(items, "latex", titles);
    assert.match(tex, /\\section\*\{Response to Reviewers\}/);
    assert.match(tex, /\\subsection\*\{Reviewer 1\}/);
  });
});
