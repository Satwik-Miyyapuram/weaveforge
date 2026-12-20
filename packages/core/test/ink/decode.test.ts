/**
 * Choosing among an engine's readings of each word (decode.ts).
 *
 * Boundary smoke checks; the decoding edge cases live in the wf-core ink tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { INK_ENGINE_MAX_CONFIDENCE, type InkWordReadings } from "../../src/ink/parts.js";
import { inkUnsureConfidence, isUnsureLine } from "../../src/ink/parts-2.js";
import { rust } from "../../src/shared/rust.js";

const w = (candidates: string[], known?: boolean[] | null, join?: string): InkWordReadings => ({
  candidates,
  ...(known !== undefined ? { known } : {}),
  ...(join ? { join } : {}),
});

test("a dictionary word beats a non-word pick, and the engine's text is an alternative", () => {
  const clean = rust().decodeInkWords([w(["the", "he"], [true, true]), w(["fox"], [true])], [], "the fox");
  assert.equal(clean.text, "the fox");
  assert.equal(clean.conf, INK_ENGINE_MAX_CONFIDENCE);
  const line = rust().decodeInkWords([w(["lorown", "brown"], [false, true])], [], "lorown");
  assert.equal(line.text, "brown");
  assert.equal(line.alternatives?.[0], "lorown");
  assert.equal(rust().decodeInkWords([w(["softmox", "softmax"], [false, false])], ["softmax"]).text, "softmax");
});

test("a word with no dictionary reading makes the line unsure", () => {
  const line = rust().decodeInkWords([w(["the"], [true]), w(["garlded", "garbled"], [false, false])], []);
  assert.equal(line.text, "the garlded");
  assert.ok(line.conf < inkUnsureConfidence());
  assert.ok(isUnsureLine(line));
  assert.deepEqual(line.alternatives, ["the garbled"]);
});

test("splits and joins, and vocabulary parts", () => {
  const split = rust().decodeInkWords([w(["seedsmatters", "seeds matters"], [false, true])], []);
  assert.equal(split.text, "seeds matters");
  const draft = rust().decodeInkWords([w(["dr", "Dr"], [false, true], "draft"), w(["aft"], [true])], []);
  assert.equal(draft.text, "draft");
  const words = rust().inkVocabularyWords(["Graph-prior module"]);
  for (const word of ["graphprior", "graph", "prior", "module"]) assert.ok(words.has(word), word);
});
