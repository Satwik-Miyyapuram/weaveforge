/**
 * Opening a PDF sent every text run into wasm three times on the main thread:
 * once for the outline, once copied to the worker, and once more to shape the
 * worker's analysis into the overlay index. The worker now builds the outline
 * and the index too, and posts back only results.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { OutlineTextItem } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

import { runAnalysisJob } from "../analysis-job";

before(async () => {
  await loadTestCore();
});

const item = (str: string, x: number, y: number, size = 10) => ({
  str,
  dir: "ltr",
  width: str.length * size * 0.5,
  height: size,
  transform: [size, 0, 0, size, x, y],
  fontName: "f1",
  hasEOL: true,
});

const pages = [
  {
    pageNumber: 1,
    items: [item("1 Introduction", 72, 700, 14), item("As shown in [1], text.", 72, 680)],
    links: [],
  },
  {
    pageNumber: 2,
    items: [item("References", 72, 700, 14), item("[1] A. Author. A paper. 2020.", 72, 680)],
    links: [],
  },
];

test("the analysis job posts the index the main thread would have built", () => {
  const core = readyCore();
  const response = runAnalysisJob({ id: 7, kind: "analysis", pages, outline: [] }, core);
  assert.equal(response.type, "complete");
  if (response.type !== "complete") return;
  assert.equal(response.id, 7);
  const expected = core.indexFromAnalysis(response.analysis, pages);
  assert.deepEqual(response.index.references, expected.references);
  assert.deepEqual([...response.index.byIndex.keys()], [...expected.byIndex.keys()]);
  assert.deepEqual([...response.index.mentionsByPage.entries()], [...expected.mentionsByPage.entries()]);
  assert.equal(response.index.fingerprint, expected.fingerprint);
});

test("the outline job posts the outline the main thread would have built", () => {
  const core = readyCore();
  const outlinePages: OutlineTextItem[][] = pages.map((page) =>
    page.items.map((it) => ({ str: it.str, fontSize: it.height, x: it.transform[4]!, y: it.transform[5]!, page: page.pageNumber })),
  );
  const response = runAnalysisJob({ id: 8, kind: "outline", pages: outlinePages }, core);
  assert.deepEqual(response, { id: 8, type: "outline", outline: core.outlineFromText(outlinePages) });
});

test("a failing job posts an error instead of throwing", () => {
  const core = readyCore();
  const broken = { ...core, outlineFromText: () => { throw new Error("boom"); } } as typeof core;
  assert.deepEqual(runAnalysisJob({ id: 9, kind: "outline", pages: [] }, broken), { id: 9, type: "error", message: "boom" });
});
