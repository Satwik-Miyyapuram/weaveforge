import type { Paper, ReportSection } from "@weaveforge/core";
import { escapeLatexCell } from "@/lib/export-utils";
import { buildKnownCiteKeys, extractCitationTokens, extractCitedPapers } from "./report-bibliography";
import { loadSectionFormat, looksLikeLatex, markdownToLatexDraft } from "./latex-section";

export type VenueTemplateId = "neurips" | "icml" | "iclr" | "ieee" | "acm" | "thesis";

export interface VenueTemplate {
  id: VenueTemplateId;
  label: string;
  description: string;
}

export const VENUE_TEMPLATES: readonly VenueTemplate[] = [
  { id: "neurips", label: "NeurIPS", description: "neurips_2026 single-column preprint/submission preamble" },
  { id: "icml", label: "ICML", description: "icml2026 two-column conference style" },
  { id: "iclr", label: "ICLR", description: "iclr2026_conference style with natbib" },
  { id: "ieee", label: "IEEE Conference", description: "IEEEtran conference two-column format" },
  { id: "acm", label: "ACM (acmart)", description: "ACM sigconf two-column proceedings format" },
  { id: "thesis", label: "MSc / PhD Thesis", description: "Clean report class with chapters, booktabs, and hyperref" },
];

/** Builds a ready-to-compile LaTeX main.tex scaffold for the chosen venue. */
export function buildVenueLatexTemplate(
  venue: VenueTemplateId,
  title: string,
  sections: readonly (Pick<ReportSection, "title" | "sectionNo" | "notes"> & { id?: string })[],
): string {
  const safeTitle = escapeLatexCell(title.trim() || "Untitled Paper");
  const body = sections
    .map((s) => {
      const cmd = venue === "thesis" ? "\\chapter" : "\\section";
      const raw = (s.notes ?? "").trim();
      const isLatex = raw ? (s.id ? loadSectionFormat(s.id, raw) === "latex" : looksLikeLatex(raw)) : false;
      const content = !raw
        ? "% TODO: draft section content"
        : isLatex
          ? raw
          : markdownToLatexDraft(raw);
      return `${cmd}{${escapeLatexCell(s.title)}}\n${content}\n`;
    })
    .join("\n");

  const preambles: Record<VenueTemplateId, string> = {
    neurips: `\\documentclass{article}
\\usepackage[preprint]{neurips_2026}
\\usepackage[utf8]{inputenc}
\\usepackage{booktabs,graphicx,amsmath,amssymb,hyperref}`,
    icml: `\\documentclass{article}
\\usepackage{icml2026}
\\usepackage{booktabs,graphicx,amsmath,amssymb,hyperref}`,
    iclr: `\\documentclass{article}
\\usepackage{iclr2026_conference,times}
\\usepackage{booktabs,graphicx,amsmath,amssymb,hyperref}`,
    ieee: `\\documentclass[conference]{IEEEtran}
\\usepackage{cite,booktabs,graphicx,amsmath,amssymb,hyperref}`,
    acm: `\\documentclass[sigconf]{acmart}
\\usepackage{booktabs,graphicx,amsmath}`,
    thesis: `\\documentclass[11pt,a4paper]{report}
\\usepackage[margin=1in]{geometry}
\\usepackage{booktabs,graphicx,amsmath,amssymb,hyperref}`,
  };

  const bibStyle = venue === "ieee" ? "IEEEtran" : venue === "acm" ? "ACM-Reference-Format" : "plainnat";

  return `${preambles[venue]}

\\title{${safeTitle}}
\\author{Your Name}

\\begin{document}
\\maketitle

${body}
\\bibliographystyle{${bibStyle}}
\\bibliography{references}
\\end{document}
`;
}

export interface ReadinessFinding {
  severity: "blocker" | "warning";
  category: "sections" | "citations" | "metadata";
  message: string;
}

export interface ReadinessReport {
  sectionCount: number;
  citedCount: number;
  totalWords: number;
  findings: ReadinessFinding[];
}

/** Audits report sections and cited papers for common pre-submission issues. */
export function auditSubmissionReadiness(
  sections: readonly ReportSection[],
  papers: readonly Paper[],
): ReadinessReport {
  const findings: ReadinessFinding[] = [];
  const totalWords = sections.reduce((sum, s) => sum + (s.wordCount || 0), 0);
  const cited = extractCitedPapers(sections, papers);

  const knownKeys = buildKnownCiteKeys(papers);
  for (const s of sections) {
    const title = s.title.toLowerCase().trim();
    if (title) knownKeys.add(title);
  }

  for (const s of sections) {
    if (!s.notes?.trim()) {
      findings.push({
        severity: "blocker",
        category: "sections",
        message: `Section “${s.title}” has no draft text yet.`,
      });
    } else if (s.targetWords && s.wordCount < s.targetWords * 0.5) {
      findings.push({
        severity: "warning",
        category: "sections",
        message: `Section “${s.title}” is at ${s.wordCount}/${s.targetWords} target words.`,
      });
    }
    const tokens = extractCitationTokens(s.notes ?? "");
    for (const tok of tokens) {
      const lower = tok.toLowerCase().trim();
      const stripped = lower.replace(/^cite:/, "");
      const normTok = lower.replace(/[^a-z0-9]+/g, " ").trim();
      if (lower.length > 2 && !knownKeys.has(lower) && !knownKeys.has(stripped) && !knownKeys.has(normTok)) {
        findings.push({
          severity: "warning",
          category: "citations",
          message: `Possible unresolved reference “${tok}” in “${s.title}”.`,
        });
      }
    }
  }

  for (const p of cited) {
    const missing: string[] = [];
    if (!p.year) missing.push("year");
    if (!p.venue) missing.push("venue");
    if (!p.doi && !p.arxivId) missing.push("DOI/arXiv");
    if (missing.length > 0) {
      findings.push({
        severity: "warning",
        category: "metadata",
        message: `Cited paper “${p.title}” is missing ${missing.join(", ")}.`,
      });
    }
  }

  return {
    sectionCount: sections.length,
    citedCount: cited.length,
    totalWords,
    findings,
  };
}
