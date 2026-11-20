/**
 * The freeform page's pen starts at the text slot in canonical (Paper) form,
 * so a new stroke draws as the theme's text colour on any theme and exports
 * as dark ink on white.
 */

import assert from "node:assert/strict";
import { before, test } from "node:test";

import { parseHex } from "culori";

import { loadTestCore } from "@/lib/test/load-test-core";
import { INK_RENDER_COLOURS, type InkPalette } from "@/features/ink/render/parts-1";
import { inkThemeOf, resolveInkColour } from "@/features/ink/render/resolve-ink-colour";
import { PAPER_INK_SLOTS } from "@/features/ink/render/map-ink-colour";
import { DEFAULT_PEN_COLOUR, penColourFrom, penSlotOf, slotPenColour } from "../application/pen-colour";

before(loadTestCore);

test("a stored hex is the pen colour, lower-cased", () => {
  assert.equal(penColourFrom("#AABBCC"), "#aabbcc");
});

test("anything else falls back to the default pen", () => {
  for (const raw of [undefined, null, 3, "red", "#abc", "#gggggg", "#aabbccdd", {}]) {
    assert.equal(penColourFrom(raw), DEFAULT_PEN_COLOUR);
  }
});

test("the default pen is a hex the colour input and Excalidraw export accept", () => {
  assert.match(DEFAULT_PEN_COLOUR, /^#[0-9a-f]{6}$/);
});

test("on a dark theme the default pen draws as the theme's light text colour", () => {
  const c = parseHex("#e7ebf1")!;
  const palette: InkPalette = { ...INK_RENDER_COLOURS, text: [c.r, c.g, c.b] };
  const drawn = resolveInkColour(DEFAULT_PEN_COLOUR, { palette, theme: inkThemeOf(palette, "#14171c") });
  assert.equal(drawn, "#e7ebf1");
});

test("a quick colour from the ink bar becomes the canonical hex of its slot (I16)", () => {
  assert.equal(slotPenColour("accent"), PAPER_INK_SLOTS.accent);
  assert.equal(slotPenColour("text"), DEFAULT_PEN_COLOUR);
});

test("the pen's slot is found back from its hex, so the bar marks the swatch in use", () => {
  assert.equal(penSlotOf(PAPER_INK_SLOTS.danger), "danger");
  assert.equal(penSlotOf(PAPER_INK_SLOTS.good.toUpperCase()), "good");
  assert.equal(penSlotOf("#123456"), undefined, "a custom colour from the picker matches no swatch");
});
