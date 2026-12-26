import assert from "node:assert/strict";
import { test } from "node:test";

import { DOCS_ORIGIN, redirectFiles, redirectPage, redirectTarget } from "../scripts/lib/docs-redirects.mjs";

const STEMS = ["notes", "papers"];

test("an old /docs/using page goes to the same page on the docs site", () => {
  assert.equal(redirectTarget("using/notes", STEMS), "https://docs.weaveforge.org/notes.html");
});

test("an old page with no new equivalent goes to the docs home", () => {
  assert.equal(redirectTarget("building/architecture", STEMS), `${DOCS_ORIGIN}/`);
  assert.equal(redirectTarget("", STEMS), `${DOCS_ORIGIN}/`);
});

test("redirectFiles writes an index.html for /docs and each old page", () => {
  const files = redirectFiles(["", "using/notes", "using/gone", "building/architecture"], STEMS);
  assert.deepEqual([...files.keys()].sort(), [
    "docs/building/architecture/index.html",
    "docs/index.html",
    "docs/using/gone/index.html",
    "docs/using/notes/index.html",
  ]);
  assert.match(files.get("docs/using/notes/index.html"), /content="0; url=https:\/\/docs\.weaveforge\.org\/notes\.html\?from=www"/);
  assert.match(files.get("docs/using/notes/index.html"), /location\.replace\("https:\/\/docs\.weaveforge\.org\/notes\.html\?from=www"\)/);
  assert.match(files.get("docs/index.html"), /https:\/\/docs\.weaveforge\.org\//);
});

test("the redirect goes to a URL no old cached docs-to-www redirect matches, so it cannot loop", () => {
  // Browsers keep the old permanent docs.weaveforge.org/ -> www.weaveforge.org/docs/
  // redirect; landing on the exact same URL sent them back to this page forever.
  const page = redirectPage(`${DOCS_ORIGIN}/`);
  assert.match(page, /content="0; url=https:\/\/docs\.weaveforge\.org\/\?from=www"/);
  assert.match(page, /location\.replace\("https:\/\/docs\.weaveforge\.org\/\?from=www"\)/);
  // The link people read and the canonical stay the clean URL.
  assert.match(page, /<link rel="canonical" href="https:\/\/docs\.weaveforge\.org\/">/);
  assert.match(page, /<a href="https:\/\/docs\.weaveforge\.org\/">/);
});

test("redirectPage escapes HTML special characters, preserves query/fragment, and rejects invalid targets", () => {
  const page = redirectPage("https://docs.weaveforge.org/a'b<c>d\"&e.html");
  assert.match(page, /href="https:\/\/docs\.weaveforge\.org\/a&#39;b&lt;c&gt;d&quot;&amp;e\.html"/);
  assert.doesNotMatch(page, /<c>/);
  assert.match(page, /location\.replace\("https:\/\/docs\.weaveforge\.org\/a'b%3Cc%3Ed%22&e\.html\?from=www"\)/);

  const withQueryAndHash = redirectPage("https://docs.weaveforge.org/notes.html?tab=1#top");
  assert.match(withQueryAndHash, /url=https:\/\/docs\.weaveforge\.org\/notes\.html\?tab=1&amp;from=www#top"/);
  assert.match(withQueryAndHash, /location\.replace\("https:\/\/docs\.weaveforge\.org\/notes\.html\?tab=1&from=www#top"\)/);

  assert.throws(() => redirectPage("http://docs.weaveforge.org/"), /https:\/\//);
  assert.throws(() => redirectPage("https://"), /https:\/\//);
  assert.throws(() => redirectPage("https://docs.weaveforge.org/a\r\nb"), /https:\/\//);
  assert.throws(() => redirectPage("javascript:alert(1)"), /https:\/\//);
  assert.throws(() => redirectPage("/relative"), /https:\/\//);
});
