import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { TextPositionSelector, TextQuoteSelector } from "../src/index.js";
import { findQuoteMatches, normaliseWhitespace, pickNearestMatch, resolvePositionSelector, resolveTextAnchor } from "../src/index.js";
import { initSync } from "../src/index.js";

// Boundary smoke checks; the matching edge cases live in the wf-core reader tests.
const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

const quote = (partial: Omit<TextQuoteSelector, "type">): TextQuoteSelector => ({
  type: "TextQuoteSelector",
  ...partial,
});

const position = (start: number, end: number): TextPositionSelector => ({
  type: "TextPositionSelector",
  start,
  end,
});

test("findQuoteMatches applies affixes and returns spans into the original text", () => {
  assert.deepEqual(findQuoteMatches("xx foo yy foo zz", quote({ exact: "foo", prefix: "yy ", suffix: " zz" })), [{ start: 10, end: 13 }]);
  const text = "alpha\tbeta\ngamma";
  const [span] = findQuoteMatches(text, quote({ exact: "beta gamma" }));
  assert.equal(text.slice(span!.start, span!.end), "beta\ngamma");
  assert.deepEqual(findQuoteMatches("hello", quote({ exact: "" })), []);
});

test("pickNearestMatch and resolvePositionSelector", () => {
  const matches = [{ start: 0, end: 5 }, { start: 40, end: 45 }];
  assert.deepEqual(pickNearestMatch(matches, position(42, 47)), { start: 40, end: 45 });
  assert.equal(pickNearestMatch([], position(0, 1)), undefined);
  assert.deepEqual(resolvePositionSelector("abcdefghij", position(2, 5)), { start: 2, end: 5 });
  assert.equal(resolvePositionSelector("abcdefghij", position(0, 11)), null);
});

test("normaliseWhitespace maps back to original slices", () => {
  const text = "  foo\n\tbar  ";
  const { normalised, map } = normaliseWhitespace(text);
  assert.equal(normalised, "foo bar");
  assert.equal(text.slice(map[0]!, map[normalised.length]!), "foo\n\tbar");
  assert.equal(normaliseWhitespace("  xx  ", { trim: false }).normalised, " xx ");
});

test("resolveTextAnchor: quote high, position low, neither null", () => {
  const locus = { quote: quote({ exact: "latent space", prefix: "The ", suffix: " encodes" }), position: position(99, 111) };
  assert.deepEqual(resolveTextAnchor("The latent\nspace encodes structure.", locus), { start: 4, end: 16, via: "quote", confidence: "high" });
  assert.deepEqual(resolveTextAnchor("abcdefghij", { quote: quote({ exact: "missing" }), position: position(2, 6) }), {
    start: 2, end: 6, via: "position", confidence: "low",
  });
  assert.equal(resolveTextAnchor("short", { quote: quote({ exact: "absent" }) }), null);
});
