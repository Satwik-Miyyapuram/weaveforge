export type SectionFormat = "markdown" | "latex";

const STORAGE_PREFIX = "wf.report.section.format.v1:";

/** Heuristically detects whether a section body is already written in LaTeX. */
export function looksLikeLatex(text: string): boolean {
  return /\\(?:section|subsection|subsubsection|chapter|begin|textbf|emph|cite[pt]?|label|ref)\{/.test(text);
}

export function loadSectionFormat(sectionId: string, body: string): SectionFormat {
  if (typeof localStorage !== "undefined") {
    try {
      const saved = localStorage.getItem(`${STORAGE_PREFIX}${sectionId}`);
      if (saved === "latex" || saved === "markdown") return saved;
    } catch {
      // Ignore storage errors
    }
  }
  return looksLikeLatex(body) ? "latex" : "markdown";
}

export function saveSectionFormat(sectionId: string, format: SectionFormat): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${sectionId}`, format);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Converts a Markdown report draft into clean LaTeX (`\section`, `\textbf`,
 * `\emph`, `\begin{itemize}`, `\cite{key}`) while preserving inline/display math.
 */
export function markdownToLatexDraft(
  md: string,
  resolveCiteKey?: (title: string) => string | null,
): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inList = false;

  const inline = (s: string): string => {
    let r = s;
    r = r.replace(/\[\[([^\]|#]+?)(?:[|#][^\]]*)?\]\]/g, (_m, title: string) => {
      const key = resolveCiteKey?.(title.trim());
      return key ? `\\cite{${key}}` : `\\cite{${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "")}}`;
    });
    r = r.replace(/\[@([A-Za-z0-9_.:-]+)\]/g, "\\cite{$1}");
    r = r.replace(/\*\*([^*]+)\*\*/g, "\\textbf{$1}");
    r = r.replace(/(^|[^*])\*([^*]+)\*/g, "$1\\emph{$2}");
    r = r.replace(/`([^`]+)`/g, "\\texttt{$1}");
    return r;
  };

  const closeList = () => {
    if (inList) {
      out.push("\\end{itemize}");
      inList = false;
    }
  };

  for (const line of lines) {
    const t = line.trim();
    const h3 = t.match(/^###\s+(.+)$/);
    if (h3) {
      closeList();
      out.push(`\\subsubsection{${inline(h3[1]!)}}`);
      continue;
    }
    const h2 = t.match(/^##\s+(.+)$/);
    if (h2) {
      closeList();
      out.push(`\\subsection{${inline(h2[1]!)}}`);
      continue;
    }
    const h1 = t.match(/^#\s+(.+)$/);
    if (h1) {
      closeList();
      out.push(`\\section{${inline(h1[1]!)}}`);
      continue;
    }
    const li = t.match(/^[-*]\s+(.+)$/);
    if (li) {
      if (!inList) {
        out.push("\\begin{itemize}");
        inList = true;
      }
      out.push(`  \\item ${inline(li[1]!)}`);
      continue;
    }
    if (!t) {
      closeList();
      out.push("");
      continue;
    }
    closeList();
    out.push(inline(line));
  }
  closeList();
  return out.join("\n").trim();
}

/**
 * Converts a LaTeX section into clean Markdown + KaTeX math so Read mode
 * previews headings, emphasis, lists, citations, and equations cleanly.
 */
export function latexToMarkdownPreview(tex: string): string {
  let s = tex.replace(/\r\n/g, "\n");
  // Drop LaTeX comments (unescaped %)
  s = s.replace(/(^|[^\\])%.*$/gm, "$1");
  // Display equation environments -> $$...$$ for KaTeX
  s = s.replace(/\\begin\{(?:equation|align|gather)\*?\}([\s\S]*?)\\end\{(?:equation|align|gather)\*?\}/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`);
  // Headings
  s = s.replace(/\\chapter\*?\{([^}]+)\}/g, "# $1");
  s = s.replace(/\\section\*?\{([^}]+)\}/g, "## $1");
  s = s.replace(/\\subsection\*?\{([^}]+)\}/g, "### $1");
  s = s.replace(/\\subsubsection\*?\{([^}]+)\}/g, "#### $1");
  // Lists
  s = s.replace(/\\begin\{(?:itemize|enumerate)\}/g, "");
  s = s.replace(/\\end\{(?:itemize|enumerate)\}/g, "");
  s = s.replace(/^\s*\\item\s+/gm, "- ");
  // Inline formatting & citations
  s = s.replace(/\\textbf\{([^}]+)\}/g, "**$1**");
  s = s.replace(/\\(?:emph|textit)\{([^}]+)\}/g, "*$1*");
  s = s.replace(/\\texttt\{([^}]+)\}/g, "`$1`");
  s = s.replace(/\\cite[pt*?]?\{([^}]+)\}/g, "[$1]");
  s = s.replace(/\\(?:label|ref|eqref)\{([^}]+)\}/g, "`$1`");
  return s.trim();
}
