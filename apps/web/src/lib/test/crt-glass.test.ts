/**
 * The CRT glass around an ink canvas (crt-glass): four strips that tile the
 * window minus the canvas, so no DOM ever sits over the canvas.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { glassOwner, holesUnder, offScreen, stripsAround, type Rect } from "@/lib/theme/crt-glass";

const area = (r: Rect) => r.width * r.height;
const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

test("the strips cover the window except the hole, and never overlap it or each other", () => {
  const hole = { left: 240, top: 80, width: 900, height: 600 };
  const strips = stripsAround([hole], 1400, 900);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1400 * 900 - area(hole));
  for (const s of strips) assert.equal(overlaps(s, hole), false);
  for (let i = 0; i < strips.length; i++)
    for (let j = i + 1; j < strips.length; j++) assert.equal(overlaps(strips[i]!, strips[j]!), false);
});

test("a hole touching the window edges leaves no empty strips", () => {
  const strips = stripsAround([{ left: 0, top: 50, width: 1000, height: 750 }], 1000, 800);
  assert.deepEqual(strips, [{ left: 0, top: 0, width: 1000, height: 50 }]);
});

test("a hole partly off screen is clipped to the window", () => {
  const strips = stripsAround([{ left: -20, top: -10, width: 520, height: 410 }], 1000, 800);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1000 * 800 - 500 * 400);
  for (const s of strips) assert.ok(s.left >= 0 && s.top >= 0 && s.width > 0 && s.height > 0);
});

test("an empty or off-screen hole gives the whole window as one strip", () => {
  const whole = [{ left: 0, top: 0, width: 1000, height: 800 }];
  assert.deepEqual(stripsAround([{ left: 0, top: 0, width: 0, height: 0 }], 1000, 800), whole);
  assert.deepEqual(stripsAround([{ left: 2000, top: 0, width: 300, height: 300 }], 1000, 800), whole);
});

test("fractional rects are snapped outward, so the hole never shrinks onto the canvas", () => {
  const strips = stripsAround([{ left: 10.4, top: 20.6, width: 100.2, height: 50.1 }], 200, 100);
  const hole = { left: 10, top: 20, width: 101, height: 51 };
  for (const s of strips) assert.equal(overlaps(s, hole), false);
});

test("no hole at all gives the whole window as one strip", () => {
  assert.deepEqual(stripsAround([], 1000, 800), [{ left: 0, top: 0, width: 1000, height: 800 }]);
});

test("two canvases side by side (split view): the strips cover the window minus both", () => {
  const holes = [
    { left: 100, top: 80, width: 400, height: 600 },
    { left: 600, top: 120, width: 300, height: 500 },
  ];
  const strips = stripsAround(holes, 1000, 800);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1000 * 800 - area(holes[0]!) - area(holes[1]!));
  for (const s of strips) for (const h of holes) assert.equal(overlaps(s, h), false);
  for (let i = 0; i < strips.length; i++)
    for (let j = i + 1; j < strips.length; j++) assert.equal(overlaps(strips[i]!, strips[j]!), false);
});

test("overlapping holes are cut once", () => {
  const holes = [
    { left: 100, top: 100, width: 200, height: 200 },
    { left: 200, top: 200, width: 200, height: 200 },
  ];
  const strips = stripsAround(holes, 500, 500);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 500 * 500 - (200 * 200 * 2 - 100 * 100));
});

// A note tab kept alive in the background keeps its canvas mounted at 0x0.
const hidden = { left: 0, top: 0, width: 0, height: 0 };
const shown = { left: 100, top: 100, width: 500, height: 400 };

test("the first visible canvas draws the glass, and every visible canvas is a hole", () => {
  assert.deepEqual(glassOwner([hidden, shown, hidden, shown]), { owner: 1, holes: [shown, shown] });
});

test("with every canvas hidden, the first one draws the whole window", () => {
  assert.deepEqual(glassOwner([hidden, hidden]), { owner: 0, holes: [] });
});

test("with no canvas, nobody draws", () => {
  assert.equal(glassOwner([]), null);
});

test("a canvas under a modal is no hole, so the glass runs over the modal unbroken", () => {
  const note = { left: 240, top: 80, width: 900, height: 600 };
  assert.deepEqual(glassOwner([note], [true]), { owner: 0, holes: [] });
  const other = { left: 0, top: 0, width: 100, height: 100 };
  assert.deepEqual(glassOwner([note, other], [true, false]), { owner: 1, holes: [other] });
});

// The workspace stays mounted behind other screens at full size, hidden with
// `visibility: hidden` (workspace-host.tsx): its canvas has a box but is not seen.
test("a canvas that is laid out but not seen is no hole", () => {
  const seen = (shown: boolean) => ({ checkVisibility: () => shown }) as unknown as HTMLElement;
  assert.equal(offScreen(seen(false)), true);
  assert.equal(offScreen(seen(true)), false);
  const workspace = { left: 320, top: 147, width: 1110, height: 727 };
  const note = { left: 302, top: 413, width: 711, height: 607 };
  assert.deepEqual(glassOwner([note, workspace], [false, true]), { owner: 0, holes: [note] });
});

test("the glass is measured again when the workspace is shown or hidden", () => {
  const source = readFileSync(fileURLToPath(new URL("../theme/crt-glass.tsx", import.meta.url)), "utf8");
  assert.match(source, /attributeFilter: \[[^\]]*"data-shown"/);
  assert.match(source, /covered\(element\) \|\| offScreen\(element\)/);
});

// A menu, popover or tooltip opened over a canvas is opaque DOM in the hole, so
// the lines under the canvas cannot show through it; the glass must cover it.
const canvas = { left: 100, top: 100, width: 600, height: 400 };

test("a menu over part of a canvas is glass: the strips cover it and never the rest of the canvas", () => {
  const menu = { left: 600, top: 80, width: 200, height: 160 };
  const strips = stripsAround(holesUnder([canvas], [menu]), 1000, 800);
  const overMenu = { left: 600, top: 100, width: 100, height: 140 };
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1000 * 800 - area(canvas) + area(overMenu));
  const bare = { left: 100, top: 100, width: 500, height: 400 };
  for (const s of strips) assert.equal(overlaps(s, bare), false);
  for (let i = 0; i < strips.length; i++)
    for (let j = i + 1; j < strips.length; j++) assert.equal(overlaps(strips[i]!, strips[j]!), false);
});

test("a menu's DOMRect (sides as getters, not own fields) is cut out too", () => {
  // getBoundingClientRect keeps left/width on the prototype, so spreading it copies nothing.
  class Box {
    constructor(private readonly r: { left: number; top: number; width: number; height: number }) {}
    get left() { return this.r.left; }
    get top() { return this.r.top; }
    get width() { return this.r.width; }
    get height() { return this.r.height; }
  }
  const menu = { left: 600, top: 80, width: 200, height: 160 };
  assert.deepEqual(holesUnder([canvas], [new Box(menu)]), holesUnder([canvas], [menu]));
});

test("a menu off the canvas leaves the hole as it is", () => {
  assert.deepEqual(holesUnder([canvas], [{ left: 800, top: 0, width: 100, height: 100 }]), [canvas]);
});

test("a surface over the whole canvas leaves no hole", () => {
  assert.deepEqual(holesUnder([canvas], [{ left: 0, top: 0, width: 1000, height: 800 }]), []);
});

test("two overlapping menus over a canvas are covered once", () => {
  const menus = [
    { left: 150, top: 150, width: 100, height: 100 },
    { left: 200, top: 200, width: 100, height: 100 },
  ];
  const strips = stripsAround(holesUnder([canvas], menus), 1000, 800);
  assert.equal(strips.reduce((sum, s) => sum + area(s), 0), 1000 * 800 - area(canvas) + (100 * 100 * 2 - 50 * 50));
});
