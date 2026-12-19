/**
 * A floating list never runs past the window edge: its height is capped to the
 * room between where it opens and the edge, and it scrolls inside.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { placePopover } from "../popover";
import { anchoredRect } from "../../lib/hooks/use-anchored-menu";
import { placeBarMenu } from "../../features/ink/ui/ink-bar-menus";

test("popover: a short panel opens below at its own height", () => {
  assert.deepEqual(placePopover({ top: 100, bottom: 130 }, 200, 900, 12), { top: 136, maxHeight: 900 - 136 - 12 });
});

test("popover: a panel too tall for either side stays below, capped to the room below", () => {
  const p = placePopover({ top: 100, bottom: 130 }, 2000, 900, 12);
  assert.equal(p.top, 136);
  assert.equal(p.maxHeight, 900 - 136 - 12);
});

test("popover: a panel that fits above flips above when it does not fit below", () => {
  const p = placePopover({ top: 700, bottom: 730 }, 300, 900, 12);
  assert.equal(p.top, 700 - 300 - 6);
  assert.ok(p.top + 300 <= 700);
});

test("popover: a tall panel near the bottom opens on the roomier side, capped", () => {
  const p = placePopover({ top: 700, bottom: 730 }, 2000, 900, 12);
  assert.equal(p.top, 12);
  assert.equal(p.maxHeight, 700 - 6 - 12);
});

test("anchored menu: below, capped to the space under the trigger", () => {
  const r = anchoredRect({ left: 10, width: 100, top: 100, bottom: 130 }, 300, 250);
  assert.equal(r.top, 134);
  assert.equal(r.maxHeight, 300 - 134 - 8);
});

test("anchored menu: leaves its stylesheet cap alone when there is room", () => {
  const r = anchoredRect({ left: 10, width: 100, top: 150, bottom: 176 }, 900, 250);
  assert.equal(r.top, 180);
  assert.equal(r.maxHeight, undefined);
});

test("anchored menu: upward, capped to the space above the trigger", () => {
  const r = anchoredRect({ left: 10, width: 100, top: 200, bottom: 230 }, 300, 250);
  assert.equal(r.bottom, 300 - 200 + 4);
  assert.equal(r.maxHeight, 200 - 4 - 8);
});

test("ink bar menu: the list never runs past the window bottom (More ink options, 900px)", () => {
  const button = { top: 141, bottom: 171, left: 900, right: 930 };
  const p = placeBarMenu(button, "", { lw: 220, lh: 700, vw: 1440, vh: 900 });
  assert.equal(p.top, 177);
  assert.equal(p.maxHeight, 900 - 177 - 8);
  assert.ok(p.top + p.maxHeight <= 900 - 8);
});
