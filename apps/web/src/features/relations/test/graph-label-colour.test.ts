/**
 * Graph labels take the live theme's --text, so they never draw near-white on
 * a light canvas, and the colours re-read on every theme change.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { readGraphText } from "../ui/graph-colours";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../ui/${rel}`, import.meta.url)), "utf8");
const css = (vars: Record<string, string>) => ({ getPropertyValue: (n: string) => vars[n] ?? "" });

test("labels read --text from the computed theme", () => {
  assert.equal(readGraphText(css({ "--text": " #1d1b17 ", "--ink": "#fff" })), "#1d1b17");
});

test("labels fall back to dark ink when the theme has no --text", () => {
  assert.equal(readGraphText(css({})), "#2c2a26");
  assert.equal(readGraphText(null), "#2c2a26");
});

test("graph colours re-read on the app's theme-change event, not only on attributes", () => {
  const hook = src("graph-colours.ts");
  assert.match(hook, /addEventListener\(THEME_CHANGE_EVENT/);
  assert.match(hook, /removeEventListener\(THEME_CHANGE_EVENT/);
});

test("the canvas paints labels and pin outlines with the theme text, not --ink", () => {
  const canvas = src("graph-canvas.tsx");
  assert.doesNotMatch(canvas, /getPropertyValue\("--ink"\)/);
  assert.match(canvas, /ctx\.fillStyle = colours\.text;/);
  assert.match(canvas, /ctx\.strokeStyle = colours\.text;/);
});
