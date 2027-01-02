import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import { buildOverleafExportPackage } from "../application/parts";
import type { Experiment, Paper, ReportSectionTreeNode } from "@weaveforge/core";
import { paperCiteKeys } from "@weaveforge/wasm";
import { readyCore, typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

const tree: ReportSectionTreeNode[] = [
  {
    section: {
      id: "1",
      title: "Introduction",
      status: "drafting",
      wordCount: 10,
      sortOrder: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      notes: "Hello **world** and $x=1$.",
    },
    children: [],
  },
];

const papers: Paper[] = [
  {
    id: "p1",
    title: "A Paper",
    authors: ["Ada Lovelace"],
    status: "to_read",
    tags: [],
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    year: 1843,
  },
];

test("buildOverleafExportPackage emits main.tex, bib, manifest", () => {
  const result = buildOverleafExportPackage(tree, papers, { title: "Demo" });
  const paths = result.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ["README.txt", "main.tex", "manifest.json", "references.bib"]);
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.match(main, /\\chapter\{Introduction\}/);
  assert.match(main, /\\textbf\{world\}/);
  assert.match(main, /\$x=1\$/);
  assert.equal(result.stats.sections, 1);
  assert.equal(result.stats.bibliographyEntries, 1);
  assert.equal(result.images.length, 0);
});

test("buildOverleafExportPackage collects reportimg figures", () => {
  const withFig: ReportSectionTreeNode[] = [
    {
      section: {
        ...tree[0]!.section,
        notes: "Plot:\n\n![My fig](reportimg:uid/sid/plot.webp)\n",
      },
      children: [],
    },
  ];
  const result = buildOverleafExportPackage(withFig, [], {
    includeBibliography: false,
    title: "Figs",
  });
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.match(main, /\\includegraphics\[width=\\linewidth\]\{figures\/plot\.webp\}/);
  assert.deepEqual(result.images, [
    { storagePath: "uid/sid/plot.webp", zipPath: "figures/plot.webp" },
  ]);
  assert.equal(result.stats.figures, 1);
});

test("buildOverleafExportPackage omits notes and bib when disabled", () => {
  const result = buildOverleafExportPackage(tree, [], {
    includeSectionNotes: false,
    includeBibliography: false,
  });
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.doesNotMatch(main, /\\textbf/);
  assert.ok(!result.files.some((f) => f.path === "references.bib"));
});

test("buildOverleafExportPackage turns [[Paper]] wikilinks into \\cite", () => {
  const withCite: ReportSectionTreeNode[] = [
    {
      section: {
        ...tree[0]!.section,
        notes: "Following [[A Paper]] we proceed.",
      },
      children: [],
    },
  ];
  const result = buildOverleafExportPackage(withCite, papers, { title: "Cite demo" });
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  const bib = result.files.find((f) => f.path === "references.bib")!.contents;
  assert.match(main, /Following \\cite\{paper_p1\} we proceed\./);
  // @misc, not @article: the fixture paper has no venue, and an @article
  // without a journal makes biber warn about a missing journaltitle.
  assert.match(bib, /@misc\{paper_p1,/);
  assert.equal(result.warnings.length, 0);
});

test("buildOverleafExportPackage prefers metadata.citeKey for \\cite keys", () => {
  const withKey: Paper[] = [
    {
      ...papers[0]!,
      metadata: { citeKey: "vaswani2017attention" },
    },
  ];
  const withCite: ReportSectionTreeNode[] = [
    {
      section: {
        ...tree[0]!.section,
        notes: "See [[A Paper]].",
      },
      children: [],
    },
  ];
  const result = buildOverleafExportPackage(withCite, withKey, { title: "Keys" });
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  const bib = result.files.find((f) => f.path === "references.bib")!.contents;
  assert.match(main, /\\cite\{vaswani2017attention\}/);
  assert.match(bib, /@misc\{vaswani2017attention,/);
});

test("formatCitation emits latex, pandoc, footnote, and raw forms", () => {
  assert.equal(typedCore().formatCitation("smith2020", "latex"), "\\cite{smith2020}");
  assert.equal(typedCore().formatCitation("smith2020", "pandoc"), "[@smith2020]");
  assert.equal(typedCore().formatCitation("smith2020", "footnote"), "[^smith2020]");
  assert.equal(typedCore().formatCitation("smith2020", "raw"), "smith2020");
});

test("formatCitation returns empty string when the key is blank", () => {
  assert.equal(typedCore().formatCitation("", "latex"), "");
  assert.equal(typedCore().formatCitation("   ", "pandoc"), "");
});

test("formatCitation sanitises unsafe characters in raw keys", () => {
  assert.equal(typedCore().formatCitation("smith 2020}", "latex"), "\\cite{smith_2020_}");
  assert.equal(typedCore().formatCitation("a/b", "pandoc"), "[@a_b]");
});

test("resolveCiteKey follows metadata → bibtex → extra → doi → arxiv → id", () => {
  assert.equal(
    typedCore().resolveCiteKey({ ...papers[0]!, metadata: { citeKey: "from_meta" } }),
    "from_meta",
  );
  assert.equal(
    typedCore().resolveCiteKey({
      ...papers[0]!,
      bibtex: "@article{from_bib,\n  title={X}\n}",
      metadata: {},
    }),
    "from_bib",
  );
  assert.equal(
    typedCore().resolveCiteKey({
      ...papers[0]!,
      metadata: { extra: "Citation Key: from_extra" },
    }),
    "from_extra",
  );
  assert.equal(
    typedCore().resolveCiteKey({ ...papers[0]!, doi: "10.1000/xyz", metadata: {} }),
    "doi_10_1000_xyz",
  );
  assert.equal(
    typedCore().resolveCiteKey({ ...papers[0]!, arxivId: "2401.00001", metadata: {} }),
    "arxiv_2401_00001",
  );
  assert.equal(typedCore().resolveCiteKey({ ...papers[0]!, metadata: {} }), "paper_p1");
});

test("formatPaperCitation uses the shared resolveCiteKey precedence", () => {
  const keyed = { ...papers[0]!, metadata: { citeKey: "attn" } };
  assert.equal(typedCore().formatPaperCitation(keyed, "latex"), "\\cite{attn}");
  assert.equal(typedCore().formatPaperCitation(keyed, "pandoc"), "[@attn]");
  assert.equal(typedCore().formatPaperCitation(keyed, "footnote"), "[^attn]");
  assert.equal(typedCore().formatPaperCitation(keyed, "raw"), "attn");
});

/** Bibliography entry for a single paper, as written to references.bib. */
function bibFor(overrides: Partial<Paper>): string {
  const result = buildOverleafExportPackage(tree, [{ ...papers[0]!, ...overrides }], {
    includeBibliography: true,
  });
  return result.files.find((f) => f.path === "references.bib")!.contents;
}

test("bibtex escapes LaTeX specials that would break the Overleaf build", () => {
  const bib = bibFor({
    title: "Cost & Benefit: 100% Recall in C_4 #networks",
    authors: ["Smith & Jones"],
    venue: "Journal of 50% Things",
  });
  // Plain string comparison: these assertions are about backslashes, and a
  // regex literal would need every one doubled again for no benefit.
  assert.ok(
    bib.includes("title = {Cost \\& Benefit: 100\\% Recall in C\\_4 \\#networks}"),
    bib,
  );
  assert.ok(bib.includes("author = {Smith \\& Jones}"), bib);
  assert.ok(bib.includes("journal = {Journal of 50\\% Things}"), bib);
  // No bare special survives in a field *value*. Cite keys and entry types are
  // excluded — `paper_p1` legitimately contains an underscore.
  for (const line of bib.split("\n")) {
    const value = /^\s+\w+ = \{(.*)\}[,]?$/.exec(line)?.[1];
    if (value == null) continue;
    for (const [index, ch] of [...value].entries()) {
      if ("&%#_$".includes(ch)) {
        assert.equal(value[index - 1], "\\", `unescaped ${ch} in field value: ${line}`);
      }
    }
  }
});

test("bibtex keeps balanced braces so Better BibTeX case protection survives", () => {
  const bib = bibFor({ title: "{BERT}: Pre-training of Deep {Transformers}" });
  assert.match(bib, /title = \{\{BERT\}: Pre-training of Deep \{Transformers\}\}/);
});

test("bibtex escapes unbalanced braces, which biber cannot parse", () => {
  const bib = bibFor({ title: "Broken {brace" });
  assert.match(bib, /title = \{Broken \\{brace\}/);
});

test("bibtex picks the entry type from the venue", () => {
  assert.match(bibFor({ venue: "Journal of Machine Learning Research" }), /^@article\{/m);
  assert.match(
    bibFor({ venue: "Proceedings of the 40th International Conference on Machine Learning" }),
    /^@inproceedings\{/m,
  );
  assert.match(bibFor({ venue: "NeurIPS" }), /^@inproceedings\{/m);
  // A conference paper must carry booktitle, not journal — biblatex ignores
  // booktitle on an @article, which silently drops the venue.
  assert.match(bibFor({ venue: "CVPR" }), /booktitle = \{CVPR\}/);
});

test("bibtex uses @misc for a venueless preprint rather than a journal-less @article", () => {
  const bib = bibFor({ venue: undefined, arxivId: "1706.03762" });
  assert.match(bib, /^@misc\{/m);
  assert.doesNotMatch(bib, /journal =/);
});

test("bibtex emits the arXiv identifier and a derived url", () => {
  const bib = bibFor({ arxivId: "arXiv:1706.03762", url: undefined });
  assert.match(bib, /eprint = \{1706\.03762\}/);
  assert.match(bib, /eprinttype = \{arxiv\}/);
  assert.match(bib, /archivePrefix = \{arXiv\}/);
  assert.match(bib, /url = \{https:\/\/arxiv\.org\/abs\/1706\.03762\}/);
});

test("bibtex leaves url and doi verbatim so links are not corrupted", () => {
  const bib = bibFor({
    doi: "10.1145/3292500.3330701",
    url: "https://example.org/a_b?x=1&y=2%20z",
  });
  assert.match(bib, /doi = \{10\.1145\/3292500\.3330701\}/);
  assert.match(bib, /url = \{https:\/\/example\.org\/a_b\?x=1&y=2%20z\}/);
});

test("bibtex passthrough rewrites the key on a stored Zotero entry", () => {
  const bib = bibFor({ bibtex: "@inproceedings{their_key,\n  title={X}\n}", metadata: {} });
  assert.match(bib, /@inproceedings\{their_key,/);
});

const citingTree: ReportSectionTreeNode[] = [
  {
    section: {
      id: "1",
      title: "Introduction",
      status: "drafting",
      wordCount: 10,
      sortOrder: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      notes: "As shown in [[A Paper]] this holds.",
    },
    children: [],
  },
];

const twoPapers: Paper[] = [
  papers[0]!,
  { ...papers[0]!, id: "p2", title: "Uncited Paper", metadata: { citeKey: "uncited2020" } },
];

test("bibliographyScope 'all' exports every paper and adds nocite", () => {
  const result = buildOverleafExportPackage(citingTree, twoPapers, {
    includeBibliography: true,
    bibliographyScope: "all",
  });
  const bib = result.files.find((f) => f.path === "references.bib")!.contents;
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.match(bib, /Uncited Paper/);
  assert.equal(result.stats.bibliographyEntries, 2);
  // Without nocite, biblatex numeric would print only the cited entry.
  assert.ok(main.includes("\\nocite{*}"), main);
  assert.match(main, /\printbibliography/);
});

test("bibliographyScope 'cited' drops uncited papers and omits nocite", () => {
  const result = buildOverleafExportPackage(citingTree, twoPapers, {
    includeBibliography: true,
    bibliographyScope: "cited",
  });
  const bib = result.files.find((f) => f.path === "references.bib")!.contents;
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.match(bib, /A Paper/);
  assert.doesNotMatch(bib, /Uncited Paper/);
  assert.equal(result.stats.bibliographyEntries, 1);
  assert.ok(!main.includes("\\nocite"), main);
});

test("bibliographyScope 'cited' warns when the report cites nothing", () => {
  const result = buildOverleafExportPackage(tree, twoPapers, {
    includeBibliography: true,
    bibliographyScope: "cited",
  });
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.equal(result.stats.bibliographyEntries, 0);
  assert.ok(result.warnings.some((w) => w.includes("cites no papers")), result.warnings.join("; "));
  // No entries means no printbibliography — an empty one is a biber warning.
  assert.doesNotMatch(main, /\printbibliography/);
});

test("collectCitedKeys reads comma-separated cite lists", () => {
  assert.deepEqual(
    [...typedCore().collectCitedKeys("text \\cite{a, b} more \\cite{c}")].sort(),
    ["a", "b", "c"],
  );
});

test("buildOverleafExportPackage turns results-table refs into a tabular from current runs", () => {
  const withTable: ReportSectionTreeNode[] = [
    { section: { ...tree[0]!.section, notes: "See:\n\n![Main results](exptable:e1)\n" }, children: [] },
  ];
  const experiments = [
    { id: "e1", name: "run_a", metrics: { acc: 0.91 } },
  ] as unknown as Experiment[];
  const main = buildOverleafExportPackage(withTable, [], { title: "T", experiments })
    .files.find((f) => f.path === "main.tex")!.contents;
  assert.match(main, /\\begin\{tabular\}\{lr\}/);
  assert.match(main, /run\\_a & 0\.9100 \\\\/);
  assert.match(main, /\\caption\{Main results\}/);
  assert.doesNotMatch(main, /exptable:/);
});

test("buildOverleafExportPackage output stays byte-identical to the Rust-built package", () => {
  // Fixed clock: the Rust side only receives exportedAt, so the TS caller sets it here.
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-12T00:00:00.000Z") });
  const out = (() => {
    try {
      return buildOverleafExportPackage([], papers, { bibliographyScope: "all" });
    } finally {
      mock.timers.reset();
    }
  })();
  const file = (path: string) => out.files.find((f) => f.path === path)?.contents;

  // Empty report, one paper, scope "all": the golden fixture.
  assert.equal(
    file("main.tex"),
    [
      "% Generated by WeaveForge — Overleaf export package.",
      "% This plaintext left the WeaveForge RLS boundary by explicit user action.",
      "\\documentclass[11pt,a4paper]{report}",
      "\\usepackage[utf8]{inputenc}",
      "\\usepackage[T1]{fontenc}",
      "\\usepackage{hyperref}",
      "\\usepackage{graphicx}",
      "\\usepackage[backend=biber,style=numeric]{biblatex}",
      "\\addbibresource{references.bib}",
      "\\title{WeaveForge report export}",
      "\\author{}",
      "\\date{\\today}",
      "\\begin{document}",
      "\\maketitle",
      "\\tableofcontents",
      "\\clearpage",
      "\\nocite{*}",
      "\\printbibliography",
      "\\end{document}",
    ].join("\n"),
  );
  const key = paperCiteKeys(papers)[0]!;
  assert.equal(
    file("references.bib"),
    readyCore().joinBibtex([readyCore().paperToBibtex(papers[0]!, key)]),
  );
  assert.equal(
    file("manifest.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        exportedAt: "2026-11-12T00:00:00.000Z",
        app: "WeaveForge",
        kind: "overleaf-export-package",
        title: "WeaveForge report export",
        bibliographyScope: "all",
        files: ["main.tex", "references.bib"],
        stats: { sections: 0, equationsApprox: 0, bibliographyEntries: 1, figures: 0 },
        warnings: [],
        note: "Upload these files to a new or existing Overleaf project. WeaveForge does not push to Overleaf.",
      },
      null,
      2,
    ) + "\n",
  );
  assert.equal(
    file("README.txt"),
    [
      "WeaveForge → Overleaf export package",
      "Exported at: 2026-11-12T00:00:00.000Z",
      "",
      "Contents:",
      "  main.tex         — report outline (+ section notes as LaTeX)",
      "  references.bib   — your whole paper library; main.tex uses \\nocite{*} so every entry prints",
      "  figures/         — images from section notes (if any)",
      "  manifest.json    — export metadata and warnings",
      "",
      "How to use:",
      "  1. Create a new Overleaf project (or open an existing one).",
      "  2. Upload main.tex, references.bib, and the figures/ folder.",
      "  3. Compile in Overleaf. Fix any warnings listed in manifest.json.",
      "",
      "Citations: [[Paper Title]] wikilinks in section notes become \\cite{…} when",
      "the title matches a paper in your library (case-insensitive).",
      "",
      "Privacy: this ZIP contains plaintext. It left WeaveForge by your explicit export.",
      "WeaveForge never stores this package or your Overleaf Git token in the browser export path.",
      "",
    ].join("\n"),
  );
  assert.deepEqual(out.warnings, ["Report has no sections — main.tex is an empty shell."]);
});

test("buildOverleafExportPackage preserves LaTeX-mode sections verbatim without double-escaping", () => {
  const latexTree: ReportSectionTreeNode[] = [
    {
      section: {
        id: "sec-latex",
        title: "Method",
        status: "drafting",
        wordCount: 15,
        sortOrder: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        notes: "\\subsection{Objective}\nWe optimize \\textbf{ELBO} via \\cite{paper_p1} with $a_1 + b_2$.",
      },
      children: [],
    },
  ];
  const result = buildOverleafExportPackage(latexTree, papers, { title: "LaTeX Demo" });
  const main = result.files.find((f) => f.path === "main.tex")!.contents;
  assert.ok(
    main.includes("\\subsection{Objective}\nWe optimize \\textbf{ELBO} via \\cite{paper_p1} with $a_1 + b_2$."),
    main,
  );
  assert.ok(!main.includes("\\textbackslash"), main);
});
