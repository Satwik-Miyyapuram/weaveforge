/** The wiki's Pages card (mock B): each page with its link count, narrowed by the header search. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { WikiPagesCard } from "../ui/wiki-pages";

const PAGES = [
  { id: "a", title: "Attention", links: 3 },
  { id: "t", title: "Transformers", links: 1 },
  { id: "g", title: "Graph priors", links: 0 },
];

test("each page links to its note and shows its link count", () => {
  const html = renderToStaticMarkup(<WikiPagesCard pages={PAGES} query="" />);
  assert.match(html, /<div class="card wiki-pages" data-state="active">/);
  assert.match(html, /<h3 class="settings-group">Pages<\/h3>/);
  assert.match(html, /href="\/notes\?page=a">Attention<\/a><span class="muted">3 links<\/span>/);
  assert.match(html, />1 link<\/span>/);
  assert.match(html, />0 links<\/span>/);
});

test("the search keeps pages whose title matches, ignoring case", () => {
  const html = renderToStaticMarkup(<WikiPagesCard pages={PAGES} query="TRANS" />);
  assert.match(html, /Transformers/);
  assert.doesNotMatch(html, /Attention|Graph priors/);
});

test("no wiki yet, or no match, says so", () => {
  assert.match(renderToStaticMarkup(<WikiPagesCard pages={[]} query="" />), /No wiki pages yet\. Scan to draft some\./);
  assert.match(renderToStaticMarkup(<WikiPagesCard pages={PAGES} query="zzz" />), /No page matches “zzz”\./);
});
