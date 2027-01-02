import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractClipMetadata, isLoopbackApiUrl, parseProjectNames } from "./extract.js";

describe("browser clipper metadata extraction", () => {
  it("detects arXiv papers and derives DOI + year", () => {
    const res = extractClipMetadata({
      url: "https://arxiv.org/abs/2111.06377v2",
      title: "[2111.06377] Masked Autoencoders Are Scalable Vision Learners",
      citationTitle: "Masked Autoencoders Are Scalable Vision Learners",
      citationAuthors: ["Kaiming He", "Xinlei Chen"],
      citationDate: "2021/11/11",
    });
    assert.equal(res.isScholarly, true);
    assert.equal(res.paper.doi, "10.48550/arXiv.2111.06377");
    assert.equal(res.paper.year, 2021);
    assert.deepEqual(res.paper.authors, ["Kaiming He", "Xinlei Chen"]);
  });

  it("clips general web pages as notes with selection", () => {
    const res = extractClipMetadata({
      url: "https://example.com/blog/rust-wasm",
      title: "Rust and WASM notes",
      selection: "Keep core logic I/O-free.",
    });
    assert.equal(res.isScholarly, false);
    assert.match(res.note.body, /Source: https:\/\/example\.com\/blog\/rust-wasm/);
    assert.match(res.note.body, /Keep core logic I\/O-free\./);
  });

  it("parses project names from list_projects MCP output", () => {
    const names = parseProjectNames(
      "[projects]\nMSc Thesis | p1 | MSc Thesis | papers 10\nLab Notes | p2 | Lab Notes | notes 4\n",
    );
    assert.deepEqual(names, ["MSc Thesis", "Lab Notes"]);
  });

  it("validates citationDoi and matches scholarly hosts strictly by hostname", () => {
    const nonDoi = extractClipMetadata({
      url: "https://not-ieee.org/page?ref=ieee.org",
      title: "Not a paper",
      citationDoi: "URN:ISBN:978-0-123456-47-2",
    });
    assert.equal(nonDoi.paper.doi, "");
    assert.equal(nonDoi.isScholarly, false);

    const prefixedDoi = extractClipMetadata({
      url: "https://ieeexplore.ieee.org/document/1234567",
      title: "IEEE Paper",
      citationDoi: "https://doi.org/10.1109/CVPR.2024.00001",
    });
    assert.equal(prefixedDoi.paper.doi, "10.1109/CVPR.2024.00001");
    assert.equal(prefixedDoi.isScholarly, true);

    const acmHost = extractClipMetadata({
      url: "https://dl.acm.org/doi/10.1145/1234567",
      title: "ACM Paper",
    });
    assert.equal(acmHost.isScholarly, true);
  });

  it("only allows plain HTTP loopback URLs for the Local API", () => {
    assert.equal(isLoopbackApiUrl("http://127.0.0.1:27123/mcp"), true);
    assert.equal(isLoopbackApiUrl("http://localhost:31000/mcp"), true);
    assert.equal(isLoopbackApiUrl("https://attacker.example/mcp"), false);
    assert.equal(isLoopbackApiUrl("http://192.168.1.5:27123/mcp"), false);
    assert.equal(isLoopbackApiUrl("https://127.0.0.1:27123/mcp"), false);
    assert.equal(isLoopbackApiUrl("http://user:pass@127.0.0.1:27123/mcp"), false);
    assert.equal(isLoopbackApiUrl("not-a-url"), false);
  });

  it("derives publication year from arXiv YYMM IDs instead of misparsing YYMM as a 4-digit year", () => {
    const may2020 = extractClipMetadata({
      url: "https://arxiv.org/pdf/2005.14165.pdf",
      title: "Language Models are Few-Shot Learners",
    });
    assert.equal(may2020.paper.year, 2020);
    assert.equal(may2020.paper.doi, "10.48550/arXiv.2005.14165");

    const dec2019 = extractClipMetadata({
      url: "https://arxiv.org/pdf/1912.01234.pdf",
      title: "Dec 2019 paper",
    });
    assert.equal(dec2019.paper.year, 2019);

    const legacy1999 = extractClipMetadata({
      url: "https://arxiv.org/abs/hep-th/9901001",
      title: "Legacy 1999 paper",
    });
    assert.equal(legacy1999.paper.year, 1999);

    const legacy2006 = extractClipMetadata({
      url: "https://arxiv.org/abs/cs/0601001",
      title: "Legacy 2006 paper",
    });
    assert.equal(legacy2006.paper.year, 2006);

    const nonArxiv = extractClipMetadata({
      url: "https://proceedings.neurips.cc/paper/2023/hash/abc.html",
      title: "NeurIPS 2023 paper",
    });
    assert.equal(nonArxiv.paper.year, 2023);
  });
});
