import type { Experiment, Paper, ReportSection } from "@weaveforge/core";
import { extractCitedPapers, formatReferenceList } from "./report-bibliography";
import { latexToMarkdownPreview, loadSectionFormat, looksLikeLatex } from "./latex-section";

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

/** Lightweight, safe Markdown-to-HTML renderer for self-contained offline bundles. */
export function renderSimpleMarkdownHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inList = false;

  const inline = (line: string): string => {
    let s = escHtml(line);
    // Wikilinks [[Title|Alias]] or [[Title]]
    s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="cite">$2</span>');
    s = s.replace(/\[\[([^\]]+)\]\]/g, '<span class="cite">$1</span>');
    // Inline code, bold, italic
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return s;
  };

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = Math.min(4, heading[1]!.length + 1);
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      continue;
    }
    if (trimmed.startsWith("> ")) {
      closeList();
      out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
      continue;
    }
    const li = trimmed.match(/^[-*]\s+(.+)$/);
    if (li) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(li[1]!)}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${inline(trimmed)}</p>`);
  }
  closeList();
  return out.join("\n");
}

/**
 * Generates a single, self-contained, zero-dependency read-only HTML research
 * bundle (Report + TOC + Cited IEEE References + Collapsible BibTeX + Experiments)
 * ready to email or share with supervisors and co-authors.
 */
export function buildShareableResearchBundleHtml(opts: {
  projectTitle: string;
  sections: readonly ReportSection[];
  papers: readonly Paper[];
  experiments?: readonly Experiment[];
  bibtexText?: string;
  generatedAt?: string;
}): string {
  const title = opts.projectTitle.trim() || "WeaveForge Research Bundle";
  const dateStr = (opts.generatedAt ?? new Date().toISOString()).slice(0, 10);
  const cited = extractCitedPapers(opts.sections, opts.papers);
  const ieeeRefs = formatReferenceList(cited, "ieee");

  const tocItems = opts.sections
    .map((s) => {
      const label = s.sectionNo ? `${s.sectionNo} ${s.title}` : s.title;
      return `<li><a href="#${slugify(s.id)}">${escHtml(label)}</a> <span class="badge">${escHtml(s.status)}</span></li>`;
    })
    .join("\n");

  const sectionHtml = opts.sections
    .map((s) => {
      const label = s.sectionNo ? `${s.sectionNo} ${s.title}` : s.title;
      const rawNotes = s.notes?.trim() ?? "";
      const renderedNotes =
        rawNotes && (loadSectionFormat(s.id, rawNotes) === "latex" || looksLikeLatex(rawNotes))
          ? latexToMarkdownPreview(rawNotes)
          : rawNotes;
      const body = renderedNotes
        ? renderSimpleMarkdownHtml(renderedNotes)
        : '<p class="muted">No draft content yet.</p>';
      return `<section id="${slugify(s.id)}" class="doc-section">
  <h2>${escHtml(label)}</h2>
  ${body}
</section>`;
    })
    .join("\n");

  const experiments = opts.experiments ?? [];
  const metricKeys = Array.from(
    new Set(experiments.flatMap((e) => Object.keys(e.metrics ?? {}))),
  );
  const expHtml =
    experiments.length > 0
      ? `<section id="experiments" class="doc-section">
  <h2>Experiments (${experiments.length} runs)</h2>
  <table>
    <thead><tr><th>Run</th><th>Status</th>${metricKeys.map((k) => `<th>${escHtml(k)}</th>`).join("")}</tr></thead>
    <tbody>
      ${experiments
        .map(
          (e) =>
            `<tr><td>${escHtml(e.name)}</td><td>${escHtml(e.status)}</td>${metricKeys
              .map((k) => `<td>${escHtml(e.metrics?.[k] !== undefined ? String(e.metrics[k]) : "—")}</td>`)
              .join("")}</tr>`,
        )
        .join("\n")}
    </tbody>
  </table>
</section>`
      : "";

  const refsHtml =
    cited.length > 0
      ? `<section id="references" class="doc-section">
  <h2>References (${cited.length})</h2>
  <ol class="refs">${ieeeRefs
    .split("\n")
    .map((line) => `<li>${escHtml(line.replace(/^\[\d+\]\s*/, ""))}</li>`)
    .join("\n")}</ol>
  ${
    opts.bibtexText?.trim()
      ? `<details><summary>BibTeX (${cited.length} entries)</summary><pre>${escHtml(opts.bibtexText)}</pre></details>`
      : ""
  }
</section>`
      : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escHtml(title)} — WeaveForge Bundle</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: Georgia, "Times New Roman", serif; max-width: 820px; margin: 40px auto; padding: 0 20px; line-height: 1.65; color: #1b1b1b; background: #fcfbf8; }
  @media (prefers-color-scheme: dark) { body { color: #e8e6e1; background: #161618; } table, th, td, blockquote, pre { border-color: #333; } pre { background: #1f1f23; } }
  header { border-bottom: 2px solid #2b4c7e; padding-bottom: 14px; margin-bottom: 24px; }
  h1 { margin: 0 0 6px; font-size: 1.9rem; }
  .meta { color: #666; font-family: system-ui, sans-serif; font-size: 0.85rem; }
  .toc { background: rgba(43,76,126,0.06); padding: 14px 18px; border-radius: 8px; margin-bottom: 28px; font-family: system-ui, sans-serif; font-size: 0.9rem; }
  .toc ul { margin: 8px 0 0; padding-left: 20px; }
  .badge { font-size: 0.72rem; padding: 2px 6px; border-radius: 4px; background: rgba(0,0,0,0.08); margin-left: 6px; }
  .doc-section { margin-bottom: 32px; }
  .cite { color: #2b4c7e; font-weight: 600; }
  blockquote { border-left: 3px solid #2b4c7e; margin: 12px 0; padding: 4px 14px; color: #555; }
  table { width: 100%; border-collapse: collapse; font-family: system-ui, sans-serif; font-size: 0.88rem; margin-top: 12px; }
  th, td { border: 1px solid #d4d0c8; padding: 6px 10px; text-align: left; }
  th { background: rgba(43,76,126,0.08); }
  pre { padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 0.8rem; background: #f3f1ec; border: 1px solid #d4d0c8; }
  .muted { color: #777; font-style: italic; }
  @media print { body { max-width: none; margin: 0; } .toc { break-after: page; } }
</style>
</head>
<body>
<header>
  <h1>${escHtml(title)}</h1>
  <div class="meta">Exported from WeaveForge · ${escHtml(dateStr)} · ${opts.sections.length} sections · ${cited.length} cited references</div>
</header>
<nav class="toc"><strong>Contents</strong><ul>${tocItems}</ul></nav>
<main>
${sectionHtml}
${expHtml}
${refsHtml}
</main>
</body>
</html>`;
}
