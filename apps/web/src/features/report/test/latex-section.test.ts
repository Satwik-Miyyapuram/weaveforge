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
});
