import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  latexToMarkdownPreview,
  looksLikeLatex,
  markdownToLatexDraft,
} from "../application/latex-section";

describe("Report dual Markdown & LaTeX section helpers", () => {
  it("detects LaTeX syntax accurately", () => {
    assert.equal(looksLikeLatex("\\section{Method}\nWe use \\cite{vaswani2017}."), true);
    assert.equal(looksLikeLatex("# Method\nJust plain markdown text."), false);
  });

  it("converts Markdown drafts to LaTeX while preserving math and resolving cite keys", () => {
    const md = "## Method\nWe optimize **ELBO** with $E = mc^2$ as in [[Attention Is All You Need]].\n- First item\n- Second item";
    const tex = markdownToLatexDraft(md, (t) =>
      t === "Attention Is All You Need" ? "vaswani2017" : null,
    );
    assert.match(tex, /\\subsection\{Method\}/);
    assert.match(tex, /\\textbf\{ELBO\}/);
    assert.match(tex, /\$E = mc\^2\$/);
    assert.match(tex, /\\cite\{vaswani2017\}/);
    assert.match(tex, /\\begin\{itemize\}/);
    assert.match(tex, /\\item First item/);
    assert.match(tex, /\\end\{itemize\}/);
  });

  it("renders LaTeX sections cleanly into Markdown+KaTeX preview", () => {
    const tex = "\\section{Results}\nOur \\textbf{model} outperforms \\cite{kingma2014}.\n\\begin{equation}\ny = Wx + b\n\\end{equation}";
    const preview = latexToMarkdownPreview(tex);
    assert.match(preview, /## Results/);
    assert.match(preview, /\*\*model\*\*/);
    assert.match(preview, /\[kingma2014\]/);
    assert.match(preview, /\$\$\ny = Wx \+ b\n\$\$/);
  });

  it("preserves inline and display math spans containing asterisks in markdownToLatexDraft", () => {
    const md = "Compute $a * b * c$ and $$x * y * z$$ with `foo_bar` and *italic* text.";
    const tex = markdownToLatexDraft(md);
    assert.ok(tex.includes("$a * b * c$"), tex);
    assert.ok(tex.includes("$$x * y * z$$"), tex);
    assert.ok(tex.includes("\\texttt{foo_bar}"), tex);
    assert.ok(tex.includes("\\emph{italic}"), tex);
    assert.ok(!tex.includes("$a \\emph{"), tex);
  });

  it("handles nested braces and escaped/double-backslash comments in latexToMarkdownPreview", () => {
    const tex = [
      "\\section{Results on \\textbf{CIFAR-10}}",
      "We achieve 95\\% accuracy \\textbf{foo \\emph{bar}} \\\\ % trailing comment after line break",
    ].join("\n");
    const preview = latexToMarkdownPreview(tex);
    assert.ok(preview.includes("## Results on **CIFAR-10**"), preview);
    assert.ok(preview.includes("95\\% accuracy"), preview);
    assert.ok(preview.includes("**foo *bar***"), preview);
    assert.ok(!preview.includes("trailing comment"), preview);
  });
});
