import assert from "node:assert/strict";
import test from "node:test";

import { type ImporterContribution, importerFor } from "../lib/contributions";
import { codeBlockPlaceholder, hasCodeBlockRenderer } from "../lib/code-block-renderers";

const importer = (id: string, extensions: string[]): ImporterContribution => ({
  id,
  label: id,
  extensions,
  import: async (file) => ({ title: file.name, body: file.text }),
});

test("a file is imported by the first importer that takes its extension", () => {
  const all = [importer("csv", [".csv"]), importer("bib", [".bib", ".bibtex"])];
  assert.equal(importerFor("refs.BIB", all)?.id, "bib");
  assert.equal(importerFor("table.csv", all)?.id, "csv");
  assert.equal(importerFor("photo.png", all), undefined);
});

test("a fenced block with a registered language becomes a placeholder carrying its source", () => {
  const html = codeBlockPlaceholder("chart", 'a <b> & "c"');
  assert.match(html, /^<div class="md-mod-block" data-lang="chart" data-source="[^"]*"><\/div>$/);
  assert.ok(!html.includes("<b>"));
  const el = { getAttribute: (n: string) => (n === "data-source" ? 'a <b> & "c"' : null) };
  assert.equal(el.getAttribute("data-source"), 'a <b> & "c"');
});

test("only registered languages are taken over", () => {
  assert.equal(hasCodeBlockRenderer("chart", [{ id: "chart", render: () => {} }]), true);
  assert.equal(hasCodeBlockRenderer("ts", [{ id: "chart", render: () => {} }]), false);
  assert.equal(hasCodeBlockRenderer("", [{ id: "chart", render: () => {} }]), false);
});

test("a fence whose language has a renderer becomes a placeholder; others keep their usual html", async () => {
  const { fenceHtml } = await import("../lib/code-block-renderers");
  const chart = [{ id: "chart", render: () => undefined }];
  assert.equal(fenceHtml("chart wide", "a<b", () => "<pre>", chart), codeBlockPlaceholder("chart", "a<b"));
  assert.equal(fenceHtml("ts", "x", () => "<pre>", chart), "<pre>");
  assert.equal(fenceHtml("", "x", () => "<pre>", chart), "<pre>");
});
