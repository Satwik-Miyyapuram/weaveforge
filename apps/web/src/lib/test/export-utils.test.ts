import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bibtexCollisionSuffix,
  csvCell,
  escapeLatexCell,
  normalizeBibtexCiteKeys,
  normalizeDoi,
} from "../export-utils";

describe("export-utils", () => {
  it("escapeLatexCell escapes backslashes in a single pass without double-escaping braces", () => {
    assert.equal(escapeLatexCell("a\\b"), "a\\textbackslash{}b");
    assert.equal(
      escapeLatexCell("100% & $x_1$ #1 {a} ~ ^"),
      "100\\% \\& \\$x\\_1\\$ \\#1 \\{a\\} \\textasciitilde{} \\textasciicircum{}",
    );
    assert.equal(escapeLatexCell("line 1\r\nline 2\nline 3"), "line 1 line 2 line 3");
  });

  it("csvCell quotes fields with commas, quotes, or newlines per RFC 4180", () => {
    assert.equal(csvCell("plain"), "plain");
    assert.equal(csvCell("a,b"), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell("a\nb"), '"a\nb"');
  });

  it("normalizeDoi strips URL and doi: prefixes", () => {
    assert.equal(normalizeDoi("https://doi.org/10.1000/xyz"), "10.1000/xyz");
    assert.equal(normalizeDoi("http://dx.doi.org/10.1000/xyz"), "10.1000/xyz");
    assert.equal(normalizeDoi("DOI: 10.1000/xyz "), "10.1000/xyz");
    assert.equal(normalizeDoi(null), "");
  });

  it("bibtexCollisionSuffix produces valid base-26 alphabetic suffixes beyond 26", () => {
    assert.equal(bibtexCollisionSuffix(1), "a");
    assert.equal(bibtexCollisionSuffix(26), "z");
    assert.equal(bibtexCollisionSuffix(27), "aa");
    assert.equal(bibtexCollisionSuffix(28), "ab");
  });

  it("normalizeBibtexCiteKeys avoids collisions with pre-existing suffixed keys and >26 duplicates", () => {
    const preExisting = [
      "@article{kingma2014, title={A}}",
      "@article{kingma2014a, title={B}}",
      "@article{kingma2014, title={C}}",
    ].join("\n");
    const out = normalizeBibtexCiteKeys(preExisting);
    const keys = [...out.matchAll(/^@article\{([^,]+),/gm)].map((m) => m[1]);
    assert.deepEqual(keys, ["kingma2014", "kingma2014a", "kingma2014b"]);

    const thirty = Array.from({ length: 30 }, (_, i) => `@article{smith2020, title={P${i}}}`).join("\n");
    const out30 = normalizeBibtexCiteKeys(thirty);
    const keys30 = [...out30.matchAll(/^@article\{([^,]+),/gm)].map((m) => m[1] ?? "");
    assert.equal(new Set(keys30).size, 30);
    assert.equal(keys30[0], "smith2020");
    assert.equal(keys30[26], "smith2020z");
    assert.equal(keys30[27], "smith2020aa");
    assert.ok(keys30.every((k) => /^[a-z0-9_-]+$/.test(k)));
  });
});
