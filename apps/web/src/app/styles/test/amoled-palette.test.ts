/**
 * Amoled takes its steps from the Radix Colors dark scales (radix-ui.com/colors):
 * a black page and sidebar, cards one gray step up, status cards on each hue's
 * step 3 and chips on its step 9, so a card, its chip and the accent button sit
 * at the brightness the scale was built for. Every text pair clears WCAG AA.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../themes/amoled.css"), "utf8");
const v = (name: string) => {
  const hex = css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
  assert.ok(hex, `--${name} is a hex value`);
  return hex;
};
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

test("the page and the sidebar are true black", () => {
  assert.equal(v("bg"), "#000000");
  assert.equal(v("nav-bg"), "#000000");
});

test("a card stands off the black page and its edge stands off the card", () => {
  assert.ok(ratio(v("surface"), v("bg")) >= 1.2, "card vs page");
  assert.ok(ratio(v("border"), v("surface")) >= 1.3, "card edge vs card");
});

test("text, muted text and links clear AA on a card and on every status card", () => {
  for (const bg of ["surface", "surface2", "tint-to-read", "tint-reading", "tint-read", "tint-skimmed", "tint-danger"]) {
    for (const fg of ["text", "muted", "accent-ink"]) assert.ok(ratio(v(fg), v(bg)) >= 4.5, `${fg} on ${bg}: ${ratio(v(fg), v(bg)).toFixed(2)}`);
  }
});

test("the accent button is not brighter than the status chips and its label clears AA", () => {
  assert.ok(ratio(v("accent-fg"), v("accent")) >= 4.5, "button label");
  const chips = ["to-read", "reading", "read", "skimmed", "danger"].map((k) => lum(v(`chip-${k}`)));
  assert.ok(lum(v("accent")) <= Math.max(...chips), "accent no brighter than the brightest chip");
  for (const k of ["to-read", "reading", "read", "skimmed", "danger"]) assert.ok(ratio("#12110f", v(`chip-${k}`)) >= 4.5, `ink on chip-${k}`);
});
