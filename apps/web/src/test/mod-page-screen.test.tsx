/**
 * `/mods?id=`: a mod's own page. A mod id shows the mod and its one page (or
 * links to several); a page id mounts that page; anything else says so.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ModPageBody } from "../components/mod-page-screen";
import type { ModPageContribution } from "../lib/contributions";
import type { ModStatus } from "../lib/mods/runtime";

const mods: ModStatus[] = [
  { id: "word-count", name: "Word count", version: "1.2.0", permissions: [], state: "running", errors: [] },
  { id: "stats", name: "Stats", permissions: [], state: "running", errors: [] },
  { id: "broken", name: "Broken", permissions: [], state: "error", errors: ["boom"] },
];
const page = (id: string, label: string): ModPageContribution => ({ id, label, mount: () => {} });
const pages = [page("word-count:main", "Word count"), page("stats:week", "This week"), page("stats:year", "This year")];

const html = (id: string | null) => renderToStaticMarkup(<ModPageBody id={id} mods={mods} pages={pages} />);

test("a mod with one page mounts it without duplicating the mod's name", () => {
  const out = html("word-count");
  assert.doesNotMatch(out, /<h2[^>]*>Word count<\/h2>/);
  assert.match(out, /class="mod-mount"/);
});

test("a mod with several pages links to each", () => {
  const out = html("stats");
  assert.match(out, /href="\/mods\?id=stats%3Aweek"/);
  assert.match(out, /href="\/mods\?id=stats%3Ayear"/);
  assert.doesNotMatch(out, /class="mod-mount"/);
});

test("a page id mounts that page", () => {
  const out = html("stats:year");
  assert.match(out, /This year/);
  assert.match(out, /class="mod-mount"/);
});

test("a failed mod shows its error and how to fix it", () => {
  const out = html("broken");
  assert.match(out, /boom/);
  assert.match(out, /role="alert"/);
  assert.match(out, /href="\/settings#settings-mods"/);
});

test("an unknown id points to Settings → Editor and writing → Mods, where mods live", () => {
  for (const id of ["nope", null]) {
    const out = html(id);
    assert.match(out, /href="\/settings#settings-mods"/);
    assert.match(out, /Settings → Editor and writing → Mods/);
    assert.doesNotMatch(out, /Settings → Mods/);
    assert.doesNotMatch(out, /class="mod-mount"/);
  }
});
