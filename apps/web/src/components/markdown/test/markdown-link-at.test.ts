/** The link under a position in a line: a Markdown link's target or a bare web address. */
import assert from "node:assert/strict";
import test from "node:test";
import { linkAt } from "../markdown-link-at";

test("a Markdown link gives its target when the caret is in the label or the target", () => {
  const line = "see [the paper](https://example.org/p) now";
  assert.equal(linkAt(line, 6), "https://example.org/p");
  assert.equal(linkAt(line, 30), "https://example.org/p");
});

test("a bare web address under the caret gives itself", () => {
  const line = "visit https://example.org/a?x=1 today";
  assert.equal(linkAt(line, 12), "https://example.org/a?x=1");
});

test("a position away from any link gives null", () => {
  assert.equal(linkAt("plain words, no link", 3), null);
  assert.equal(linkAt("see [a](https://x.y) end", 22), null);
});

test("an address followed by a full stop does not keep the stop", () => {
  assert.equal(linkAt("go to https://example.org/x.", 10), "https://example.org/x");
});
