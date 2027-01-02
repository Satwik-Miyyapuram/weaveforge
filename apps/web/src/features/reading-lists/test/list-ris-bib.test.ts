import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Paper } from "@weaveforge/core";
import { normalizeBibtexKeys, papersToRis } from "../application/list-ris-bib";

describe("reading list RIS export and BibTeX key normalization", () => {
  it("exports papers in standard RIS format", () => {
    const papers: Paper[] = [
      {
        id: "p1",
        title: "Adam: A Method for Stochastic Optimization",
        authors: ["Diederik P. Kingma", "Jimmy Ba"],
        year: 2015,
        venue: "ICLR",
        doi: "10.48550/arXiv.1412.6980",
        status: "read",
        tags: ["optimisation"],
        metadata: {},
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    const ris = papersToRis(papers);
    assert.match(ris, /^TY  - JOUR/m);
    assert.match(ris, /^TI  - Adam: A Method for Stochastic Optimization/m);
    assert.match(ris, /^AU  - Diederik P\. Kingma/m);
    assert.match(ris, /^PY  - 2015/m);
    assert.match(ris, /^ER  - /m);
  });

  it("deduplicates colliding BibTeX cite keys cleanly", () => {
    const raw = `@inproceedings{kingma2014,\n  title={Paper 1}\n}\n\n@article{kingma2014,\n  title={Paper 2}\n}\n\n@article{kingma2014,\n  title={Paper 3}\n}`;
    const norm = normalizeBibtexKeys(raw);
    assert.match(norm, /@inproceedings\{kingma2014,/);
    assert.match(norm, /@article\{kingma2014a,/);
    assert.match(norm, /@article\{kingma2014b,/);
  });

  it("handles >26 collisions with base-26 suffixes and avoids pre-existing suffixed keys", () => {
    const preExisting = [
      "@article{kingma2014a,\n  title={Pre}\n}",
      "@article{kingma2014,\n  title={Base}\n}",
      "@article{kingma2014,\n  title={Dup}\n}",
    ].join("\n\n");
    const normPre = normalizeBibtexKeys(preExisting);
    const keysPre = [...normPre.matchAll(/^@article\{([^,]+),/gm)].map((m) => m[1]);
    assert.deepEqual(keysPre, ["kingma2014a", "kingma2014", "kingma2014b"]);

    const many = Array.from({ length: 28 }, (_, i) => `@article{dup2024,\n  title={P${i}}\n}`).join("\n");
    const normMany = normalizeBibtexKeys(many);
    const keysMany = [...normMany.matchAll(/^@article\{([^,]+),/gm)].map((m) => m[1]);
    assert.equal(new Set(keysMany).size, 28);
    assert.equal(keysMany[26], "dup2024z");
    assert.equal(keysMany[27], "dup2024aa");
  });
});
