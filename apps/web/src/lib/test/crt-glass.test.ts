/**
 * The CRT glass around an ink canvas (crt-glass): four strips that tile the
 * window minus the canvas, so no DOM ever sits over the canvas.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { stripsAround, type Rect } from "@/lib/theme/crt-glass";

const area = (r: Rect) => r.width * r.height;
const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

test("the strips cover the window except the hole, and never overlap it or each other", () => {
  const hole = { left: 240, top: 80, width: 900, height: 600 };
  const strips = stripsAround(hole, 1400, 900);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1400 * 900 - area(hole));
  for (const s of strips) assert.equal(overlaps(s, hole), false);
  for (let i = 0; i < strips.length; i++)
    for (let j = i + 1; j < strips.length; j++) assert.equal(overlaps(strips[i]!, strips[j]!), false);
});

test("a hole touching the window edges leaves no empty strips", () => {
  const strips = stripsAround({ left: 0, top: 50, width: 1000, height: 750 }, 1000, 800);
  assert.deepEqual(strips, [{ left: 0, top: 0, width: 1000, height: 50 }]);
});

test("a hole partly off screen is clipped to the window", () => {
  const strips = stripsAround({ left: -20, top: -10, width: 520, height: 410 }, 1000, 800);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1000 * 800 - 500 * 400);
  for (const s of strips) assert.ok(s.left >= 0 && s.top >= 0 && s.width > 0 && s.height > 0);
});

test("an empty or off-screen hole gives the whole window as one strip", () => {
  const whole = [{ left: 0, top: 0, width: 1000, height: 800 }];
  assert.deepEqual(stripsAround({ left: 0, top: 0, width: 0, height: 0 }, 1000, 800), whole);
  assert.deepEqual(stripsAround({ left: 2000, top: 0, width: 300, height: 300 }, 1000, 800), whole);
});

test("fractional rects are snapped outward, so the hole never shrinks onto the canvas", () => {
  const strips = stripsAround({ left: 10.4, top: 20.6, width: 100.2, height: 50.1 }, 200, 100);
  const hole = { left: 10, top: 20, width: 101, height: 51 };
  for (const s of strips) assert.equal(overlaps(s, hole), false);
});
