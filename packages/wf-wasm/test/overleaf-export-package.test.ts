import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  initSync,
  walkOverleafSections,
  withMissingFigures,
  type OverleafExportImage,
} from "../src/index.js";
import { missingFigureWarning } from "../src/index.js";
import type { ReportSectionTreeNode } from "../src/bindings.js";

// Boundary smoke checks; the walk edge cases live in the wf-core overleaf tests.
const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

const section = (
  id: string,
  title: string,
  notes: string | null,
  children: ReportSectionTreeNode[] = [],
): ReportSectionTreeNode => ({
  section: {
    id,
    title,
    status: "drafting",
    wordCount: 0,
    sortOrder: Number(id),
    createdAt: "2026-01-01T00:00:00.000Z",
    notes,
  } as ReportSectionTreeNode["section"],
  children,
});

/** A manifest shaped the way build-overleaf-export.ts writes it (key order matters). */
const manifest = {
  schemaVersion: 1,
  exportedAt: "2026-11-10T00:00:00.000Z",
  app: "WeaveForge",
  kind: "overleaf-export-package",
  title: "Thesis \"draft\" — é",
  bibliographyScope: null,
  files: ["main.tex", "figures/a.png", "figures/b.png"],
  stats: { sections: 2, equationsApprox: 0, bibliographyEntries: 0, figures: 2 },
  warnings: [],
  note: "Upload these files.",
};

test("withMissingFigures drops missing files, appends missingFigures last, keeps key order", () => {
  const missing: OverleafExportImage[] = [
    { zipPath: "figures/b.png", storagePath: "u/1/b.png" },
    { zipPath: "figures/b.png", storagePath: "u/1/b.png" },
  ];
  const main = { path: "main.tex", contents: "\\documentclass{report}" };
  const [tex, out] = withMissingFigures([main, { path: "manifest.json", contents: JSON.stringify(manifest, null, 2) + "\n" }], missing);
  assert.deepEqual(tex, main);
  assert.equal(
    out!.contents,
    JSON.stringify({
      ...manifest,
      files: ["main.tex", "figures/a.png"],
      warnings: [missingFigureWarning(missing[0]!), missingFigureWarning(missing[1]!)],
      missingFigures: ["figures/b.png"],
    }, null, 2) + "\n",
  );
});

test("walkOverleafSections: heading levels, renamed figures, citations", () => {
  const tree = [
    section("1", "A", "![a](reportimg:u/1/fig.png)", [section("2", "B", "cost $x$ and [[Attention Is All You Need]]")]),
    section("3", "C", "![b](reportimg:u/2/fig.png)"),
  ];
  const citeByTitle = new Map([["attention is all you need", "vaswani2017"]]);
  const walk = walkOverleafSections(tree, { includeNotes: true, citeByTitle });
  assert.deepEqual(walk.out.filter((l: string) => /^\\(chapter|section)\{/.test(l)), ["\\chapter{A}", "\\section{B}", "\\chapter{C}"]);
  assert.deepEqual(walk.images.map((i: OverleafExportImage) => i.zipPath), ["figures/fig.png", "figures/fig_2.png"]);
  assert.ok(walk.out.some((l: string) => l.includes("\\cite{vaswani2017}")));
  assert.equal(walk.stats.figures, 2);
  assert.deepEqual(walkOverleafSections([], { includeNotes: true }).out, []);
});
