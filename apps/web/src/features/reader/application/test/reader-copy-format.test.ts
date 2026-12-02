import { test } from "node:test";
import assert from "node:assert/strict";

import { formatAnnotationsMarkdown, formatQuoteWithCitation } from "../reader-copy-format";

test("a quote is copied as a blockquote followed by a citation line", () => {
  assert.equal(
    formatQuoteWithCitation({
      quote: "Attention is all you need",
      title: "Attention Paper",
      authors: "Vaswani et al.",
      year: 2017,
      page: 3,
    }),
    "> Attention is all you need\n\n— Vaswani et al. (2017), Attention Paper, p. 3",
  );
});

test("every line of a multi-line quote is quoted", () => {
  assert.equal(
    formatQuoteWithCitation({ quote: "line one\nline two", title: "T" }),
    "> line one\n> line two\n\n— T",
  );
});

test("missing authors, year or page are left out of the citation", () => {
  assert.equal(
    formatQuoteWithCitation({ quote: "q", title: "T", authors: "  ", year: null, page: null }),
    "> q\n\n— T",
  );
  assert.equal(formatQuoteWithCitation({ quote: "q", title: "T", page: 0 }), "> q\n\n— T");
});

test("the quote is trimmed and an empty title falls back to the quote alone", () => {
  assert.equal(formatQuoteWithCitation({ quote: "  q  ", title: "" }), "> q");
});

test("filtered annotations become Markdown with page, comment and tags", () => {
  const md = formatAnnotationsMarkdown([
    { text: "Key claim", comment: "check this", tags: ["method", "claim"], anchor: { zoteroPosition: { pageIndex: 2 } } },
    { text: "", comment: "just a note", tags: [], anchor: {} },
  ]);
  assert.equal(
    md,
    [
      "> Key claim",
      "",
      "- p. 3 — check this #method #claim",
      "",
      "- just a note",
    ].join("\n"),
  );
});

test("no annotations give an empty string", () => {
  assert.equal(formatAnnotationsMarkdown([]), "");
});
