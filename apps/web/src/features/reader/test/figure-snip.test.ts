import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeCanvasCropRect,
  formatFigureSnipMarkdown,
  snipFilename,
} from "../application/figure-snip";

describe("PDF figure & equation snip helper", () => {
  it("maps client selection coordinates onto DPR-scaled canvas pixels", () => {
    const crop = computeCanvasCropRect(
      { left: 150, top: 220, width: 200, height: 100 },
      { left: 100, top: 200, width: 500, height: 700 },
      1000,
      1400,
    );
    assert.deepEqual(crop, { sx: 100, sy: 40, sw: 400, sh: 200 });
  });

  it("returns null when selection does not intersect the canvas", () => {
    const crop = computeCanvasCropRect(
      { left: 0, top: 0, width: 50, height: 50 },
      { left: 200, top: 200, width: 400, height: 500 },
      800,
      1000,
    );
    assert.equal(crop, null);
  });

  it("generates clean filenames and Markdown with clickable PDF locus backlink", () => {
    assert.equal(snipFilename("Attention Is All You Need", 3), "attention-is-all-you-need-p4.png");
    const md = formatFigureSnipMarkdown({
      title: "Attention Is All You Need",
      paperId: "p-attn",
      pageIndex: 3,
      imageRef: "attention-is-all-you-need-p4.png",
    });
    assert.equal(
      md,
      "![Figure — Attention Is All You Need (p. 4)](attention-is-all-you-need-p4.png)\n> *Source: [Attention Is All You Need, p. 4](/reader?paper=p-attn&page=3)*",
    );
  });
});
