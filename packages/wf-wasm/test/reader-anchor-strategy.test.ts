import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { CombinedPdfAnchor, PdfLocus } from "../src/index.js";
import { chooseAnchorStrategy } from "../src/index.js";
import { initSync } from "../src/index.js";

// Boundary smoke checks; the strategy edge cases live in the wf-core reader tests.
const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

const locus = (exact: string): PdfLocus => ({
  quote: { type: "TextQuoteSelector", exact },
});

test("chooseAnchorStrategy: rects on hash match, quote on mismatch, none without either", () => {
  const quoteLocus = locus("latent space");
  const anchor: CombinedPdfAnchor = {
    contentHash: "abc",
    zoteroPosition: { pageIndex: 2, rects: [[1, 2, 3, 4]] },
    locus: quoteLocus,
  };
  assert.deepEqual(chooseAnchorStrategy(anchor, "abc"), {
    kind: "rects",
    position: { pageIndex: 2, rects: [[1, 2, 3, 4]] },
    confidence: "high",
  });
  assert.deepEqual(chooseAnchorStrategy(anchor, "new"), { kind: "quote", locus: quoteLocus, confidence: "low" });
  assert.deepEqual(chooseAnchorStrategy({}, "any"), { kind: "none", confidence: "low" });
});

test("chooseAnchorStrategy trusts ink paths as geometry when rects are absent", () => {
  // An ink annotation carries `paths` and no rects, and has no text to quote.
  // Treating "no rects" as "no geometry" made every ink stroke unrenderable.
  const anchor: CombinedPdfAnchor = {
    contentHash: "abc",
    zoteroPosition: { pageIndex: 3, paths: [[10, 20, 30, 40]] },
  };
  assert.deepEqual(chooseAnchorStrategy(anchor, "abc"), {
    kind: "rects",
    position: { pageIndex: 3, paths: [[10, 20, 30, 40]] },
    confidence: "high",
  });
  assert.equal(chooseAnchorStrategy({ zoteroPosition: { pageIndex: 0, paths: [[1, 2]] } }, "").kind, "none");
});
