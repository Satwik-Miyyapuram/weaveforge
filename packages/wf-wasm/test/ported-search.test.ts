import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildExcerpt,
  fuseRankings,
  indexTerms,
  initSync,
  parseQuery,
  tokenize,
  type TokenizerOptions,
} from "../src/index.js";

const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

// The TS tokenizer defaults (packages/core/src/search/search-tokenizer.ts).
// Edge cases live in wf-core tests/search_*.rs; these are boundary smoke checks.
const DEFAULTS: TokenizerOptions = {
  foldDiacritics: true,
  foldArabicDiacritics: false,
  splitCamelCase: true,
  tokenizeUrls: true,
};

test("parseQuery pulls phrases, exclusions and filters out of the ranked text", () => {
  const q = parseQuery('"message passing" kind:note kind:banana tag:#vae -baseline Latent');
  assert.deepEqual(q.phrases, ["message passing"]);
  assert.deepEqual(q.kinds, ["note"]);
  assert.deepEqual(q.tags, ["vae"]);
  assert.deepEqual(q.exclude, ["baseline"]);
  assert.equal(q.text, "message passing latent");
});

test("tokenize folds diacritics, splits camelCase, URLs and CJK", () => {
  assert.deepEqual(indexTerms("MÜLLER", DEFAULTS), ["muller"]);
  const tokens = tokenize("parseHTTPResponse https://arxiv.org/abs/2305.12345 变分", DEFAULTS);
  for (const t of ["parsehttpresponse", "response", "arxiv", "变", "变分"]) assert.ok(tokens.includes(t), t);
  assert.deepEqual(tokenize("--- ,,, ", DEFAULTS), []);
});

test("tokenize and processTerm normalize a word the same way (01-13)", () => {
  // Index terms come from tokenize, query terms from processTerm; if the two
  // fold differently, a word stops finding itself.
  const options: TokenizerOptions = { ...DEFAULTS, splitCamelCase: false };
  for (const word of ["Café", "İstanbul", "straße"]) {
    assert.ok(tokenize(word, options).includes(indexTerms(word, options)[0]!), word);
  }
});

test("buildExcerpt centres on the densest cluster and its highlights index the snippet", () => {
  const body = `alpha ${"filler ".repeat(40)}beta gamma beta gamma beta ${"filler ".repeat(40)}beta`;
  const excerpt = buildExcerpt(body, ["beta", "gamma"], { maxChars: 60 });
  const words = excerpt.highlights.map((h) => excerpt.text.slice(h.start, h.end));
  assert.deepEqual(words, ["beta", "gamma", "beta", "gamma", "beta"]);
  assert.ok(excerpt.text.startsWith("…"));
});

test("fuseRankings keeps the first list's object and lifts what both arms found", () => {
  type Hit = { id: string; excerpt?: string };
  const id = (x: Hit) => x.id;
  const keyword: Hit[] = [{ id: "a", excerpt: "…matched here…" }, { id: "b" }];
  const vectors: Hit[] = [{ id: "c" }, { id: "a" }];
  const fused = fuseRankings<Hit>([{ items: keyword }, { items: vectors }], id, { limit: 2 });
  assert.equal(fused[0]!.excerpt, "…matched here…");
  assert.equal(fused.length, 2);
});
