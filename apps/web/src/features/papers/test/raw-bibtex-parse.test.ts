import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { looksLikeRawBibtex, parseRawBibtexEntry } from "../application/raw-bibtex-parse";

describe("raw BibTeX paste parser", () => {
  it("parses a Google Scholar BibTeX entry cleanly", () => {
    const raw = `@inproceedings{vaswani2017attention,
  title={Attention Is All You Need},
  author={Vaswani, Ashish and Shazeer, Noam},
  booktitle={Advances in Neural Information Processing Systems},
  year={2017},
  doi={10.48550/arXiv.1706.03762}
}`;
    assert.equal(looksLikeRawBibtex(raw), true);
    const parsed = parseRawBibtexEntry(raw);
    assert.ok(parsed);
    assert.equal(parsed.title, "Attention Is All You Need");
    assert.deepEqual(parsed.authors, ["Ashish Vaswani", "Noam Shazeer"]);
    assert.equal(parsed.year, 2017);
    assert.equal(parsed.venue, "Advances in Neural Information Processing Systems");
    assert.equal(parsed.doi, "10.48550/arXiv.1706.03762");
  });

  it("ignores plain titles and DOIs", () => {
    assert.equal(looksLikeRawBibtex("10.1145/12345"), false);
    assert.equal(parseRawBibtexEntry("Attention Is All You Need"), null);
  });

  it("handles deeply nested braces, braced corporate authors, and bare years", () => {
    const raw = `@article{lab2024gpu,
  title = {{A {GPU}-Accelerated {CNN} for {3D} Vision}},
  author = {{Research and Development Lab} and Doe, Jane},
  journal = "Journal of \\"Fast\\" Computing",
  year = 2024,
  doi = {https://doi.org/10.1145/9999999}
}`;
    const parsed = parseRawBibtexEntry(raw);
    assert.ok(parsed);
    assert.equal(parsed.title, "A GPU-Accelerated CNN for 3D Vision");
    assert.deepEqual(parsed.authors, ["Research and Development Lab", "Jane Doe"]);
    assert.equal(parsed.venue, 'Journal of "Fast" Computing');
    assert.equal(parsed.year, 2024);
    assert.equal(parsed.doi, "10.1145/9999999");
  });
});
