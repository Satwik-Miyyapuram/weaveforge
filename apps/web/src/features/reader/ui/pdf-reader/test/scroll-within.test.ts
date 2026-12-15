/**
 * Jumping to a page moves only the reader's own scroller. scrollIntoView also
 * scrolled the window, which on a phone pushed the project bar and the reader
 * head off the top.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { scrollTopFor } from "../page-scroll-target";

const reader = readFileSync(fileURLToPath(new URL("../pdf-reader.tsx", import.meta.url)), "utf8");

const box = (top: number, height: number) => ({ top, height });

test("start puts the page's top at the scroller's top", () => {
  assert.equal(scrollTopFor(box(100, 600), 40, box(350, 800), "start"), 290);
});

test("center puts the page's middle at the scroller's middle", () => {
  assert.equal(scrollTopFor(box(100, 600), 40, box(350, 200), "center"), 90);
});

test("the result never goes above the top", () => {
  assert.equal(scrollTopFor(box(100, 600), 0, box(90, 800), "start"), 0);
});

test("the reader never calls scrollIntoView", () => {
  assert.doesNotMatch(reader, /scrollIntoView/);
});
