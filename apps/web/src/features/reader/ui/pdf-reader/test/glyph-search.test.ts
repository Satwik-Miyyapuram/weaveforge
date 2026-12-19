/**
 * Which glyphs of a text run sit inside a link box. Every glyph read is a
 * layout rect, so a left-to-right run is binary searched and only the glyphs
 * near the box are read; any other run is read glyph by glyph.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { glyphsInBox, type GlyphBox } from "../glyph-search";

/** A run of `n` 10 px glyphs from x = 0, on one line, counting reads. */
function line(n: number, at: (i: number) => GlyphBox = (i) => ({ left: i * 10, right: i * 10 + 10, top: 0, bottom: 12 })) {
  const reads: number[] = [];
  const cache = new Map<number, GlyphBox>();
  const measure = (i: number) => {
    let box = cache.get(i);
    if (!box) {
      reads.push(i);
      box = at(i);
      cache.set(i, box);
    }
    return box;
  };
  return { reads, measure };
}

const linear = (n: number, at: (i: number) => GlyphBox, box: GlyphBox) =>
  Array.from({ length: n }, (_, i) => i).filter((i) => {
    const g = at(i);
    const x = (g.left + g.right) / 2;
    const y = (g.top + g.bottom) / 2;
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  });

test("a long line reads only a few glyphs to find the linked ones", () => {
  const run = line(400);
  const hits = glyphsInBox(400, run.measure, { left: 1000, right: 1040, top: 0, bottom: 12 });
  assert.deepEqual(hits, [100, 101, 102, 103]);
  assert.ok(run.reads.length < 30, String(run.reads.length));
});

test("it finds what a glyph-by-glyph read finds", () => {
  const n = 120;
  const at = (i: number) => ({ left: i * 7, right: i * 7 + (i % 3 === 0 ? 3 : 7), top: 2, bottom: 14 });
  for (const [left, right] of [[0, 5], [-50, 30], [300, 420], [830, 900], [2000, 3000], [400, 400]] as const) {
    const box = { left, right, top: 0, bottom: 20 };
    assert.deepEqual(glyphsInBox(n, line(n, at).measure, box), linear(n, at, box), `${left}-${right}`);
  }
});

test("a box off the line's height matches nothing", () => {
  assert.deepEqual(glyphsInBox(50, line(50).measure, { left: 0, right: 500, top: 40, bottom: 60 }), []);
});

test("a vertical run is read glyph by glyph", () => {
  const at = (i: number) => ({ left: 0, right: 10, top: i * 10, bottom: i * 10 + 10 });
  const run = line(40, at);
  const box = { left: 0, right: 10, top: 100, bottom: 130 };
  assert.deepEqual(glyphsInBox(40, run.measure, box), linear(40, at, box));
  assert.equal(run.reads.length, 40);
});

test("a right-to-left run is read glyph by glyph", () => {
  const at = (i: number) => ({ left: 400 - i * 10, right: 410 - i * 10, top: 0, bottom: 12 });
  const box = { left: 100, right: 140, top: 0, bottom: 12 };
  assert.deepEqual(glyphsInBox(40, line(40, at).measure, box), linear(40, at, box));
});

test("an empty run matches nothing", () => {
  assert.deepEqual(glyphsInBox(0, () => { throw new Error("read"); }, { left: 0, right: 1, top: 0, bottom: 1 }), []);
});
