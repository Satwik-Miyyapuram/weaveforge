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
    const saved: string[] = [];
    const stash = (value: string) => {
      const idx = saved.length;
      saved.push(value);
      return `\u0000WFSPAN${idx}\u0000`;
    };

    let r = s;
    // Mask display math, inline math, and inline code before bold/italic rules
    r = r.replace(/\$\$[\s\S]*?\$\$/g, (m) => stash(m));
    r = r.replace(/(^|[^\\])(\$[^$\n]+\$)/g, (_m, pre: string, math: string) => `${pre}${stash(math)}`);
    r = r.replace(/`([^`]+)`/g, (_m, code: string) => stash(`\\texttt{${code}}`));

    r = r.replace(/\[\[([^\]|#]+?)(?:[|#][^\]]*)?\]\]/g, (_m, title: string) => {
      const key = resolveCiteKey?.(title.trim());
      return key ? `\\cite{${key}}` : `\\cite{${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "")}}`;
    });
    r = r.replace(/\[@([A-Za-z0-9_.:-]+)\]/g, "\\cite{$1}");
    r = r.replace(/\*\*([^*]+)\*\*/g, "\\textbf{$1}");
    r = r.replace(/(^|[^*])\*([^*]+)\*/g, "$1\\emph{$2}");
    r = r.replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, "$1\\emph{$2}");

    r = r.replace(/\u0000WFSPAN(\d+)\u0000/g, (_m, idx: string) => saved[Number(idx)] ?? "");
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

/** Replaces a single-argument LaTeX command while respecting balanced nested braces. */
function replaceBalancedLatexCommand(
  input: string,
  cmdPattern: RegExp,
  render: (inner: string) => string,
): string {
  let out = "";
  let pos = 0;
  cmdPattern.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = cmdPattern.exec(input)) !== null) {
    const start = match.index;
    const openBraceIdx = start + match[0].length - 1;
    let depth = 1;
    let i = openBraceIdx + 1;
    while (i < input.length && depth > 0) {
      const ch = input[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      i += 1;
    }
    if (depth !== 0) {
      cmdPattern.lastIndex = openBraceIdx + 1;
      continue;
    }
    const inner = input.slice(openBraceIdx + 1, i - 1);
    out += input.slice(pos, start) + render(inner);
    pos = i;
    cmdPattern.lastIndex = i;
  }

  return out + input.slice(pos);
}

/**
 * Converts a LaTeX section into clean Markdown + KaTeX math so Read mode
 * previews headings, emphasis, lists, citations, and equations cleanly.
 */
export function latexToMarkdownPreview(tex: string): string {
  let s = tex.replace(/\r\n/g, "\n");
  // Drop LaTeX comments (unescaped %, including after even numbers of backslashes like \\%)
  s = s.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, "$1$2");
  // Display equation environments -> $$...$$ for KaTeX
  s = s.replace(/\\begin\{(?:equation|align|gather)\*?\}([\s\S]*?)\\end\{(?:equation|align|gather)\*?\}/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`);
  // Headings (balanced braces so nested \textbf{} inside \section{} works)
  s = replaceBalancedLatexCommand(s, /\\chapter\*?\{/g, (inner) => `# ${inner}`);
  s = replaceBalancedLatexCommand(s, /\\section\*?\{/g, (inner) => `## ${inner}`);
  s = replaceBalancedLatexCommand(s, /\\subsection\*?\{/g, (inner) => `### ${inner}`);
  s = replaceBalancedLatexCommand(s, /\\subsubsection\*?\{/g, (inner) => `#### ${inner}`);
  // Lists
  s = s.replace(/\\begin\{(?:itemize|enumerate)\}/g, "");
  s = s.replace(/\\end\{(?:itemize|enumerate)\}/g, "");
  s = s.replace(/^\s*\\item\s+/gm, "- ");
  // Inline formatting & citations (loop to handle nested formatting like \textbf{foo \emph{bar}})
  for (let pass = 0; pass < 4; pass++) {
    const prev = s;
    s = replaceBalancedLatexCommand(s, /\\textbf\{/g, (inner) => `**${inner}**`);
    s = replaceBalancedLatexCommand(s, /\\(?:emph|textit)\{/g, (inner) => `*${inner}*`);
    s = replaceBalancedLatexCommand(s, /\\texttt\{/g, (inner) => `\`${inner}\``);
    s = replaceBalancedLatexCommand(s, /\\cite[pt*?]?\{/g, (inner) => `[${inner}]`);
    s = replaceBalancedLatexCommand(s, /\\(?:label|ref|eqref)\{/g, (inner) => `\`${inner}\``);
    if (s === prev) break;
  }
  return s.trim();
}
