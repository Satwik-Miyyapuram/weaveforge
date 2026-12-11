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
  assert.match(html, /<div class="card wiki-pages" data-tag-tone="1">/);
  assert.match(html, /<h3 class="settings-group">Pages<\/h3>/);
  // Mock B rows: the dashboard's list rows, page name left and its link count right.
  assert.match(html, /<ul class="dashboard-list">/);
  assert.match(html, /<a class="dashboard-list-row home-row" href="\/notes\?page=a"><span class="home-row-text">Attention<\/span><span class="home-row-action">3 links<\/span><\/a>/);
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
