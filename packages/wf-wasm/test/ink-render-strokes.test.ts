import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync } from "../src/index.js";
import { toRenderStrokes } from "../src/ink-render-strokes.js";

const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

const palette = {
  black: [0, 0, 0],
  yellow: [1, 1, 0],
  red: [1, 0, 0],
  blue: [0, 0, 1],
  text: [0.13, 0.14, 0.16],
} as const;

const stroke = (colour: string, tool: string) => ({ points: [0, 0, 0.5], width: 4, colour, tool });

test("resolves colours through the palette and flags highlighters", () => {
  const out = toRenderStrokes([stroke("black", "pen"), stroke("yellow", "highlighter")], palette);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.colour, "rgb(0, 0, 0)");
  assert.equal(out[0]!.highlighter, false);
  assert.equal(out[1]!.colour, "rgb(255, 255, 0)");
  assert.equal(out[1]!.highlighter, true);
  assert.equal(out[0]!.width, 4);
});

test("leaves out hidden positions and keeps the source points", () => {
  const source = [stroke("black", "pen"), stroke("red", "pen"), stroke("blue", "pen")];
  const out = toRenderStrokes(source, palette, new Set([0, 2]));
  assert.deepEqual(out.map((s) => s.colour), ["rgb(255, 0, 0)"]);
  assert.equal(out[0]!.points, source[1]!.points);
});

test("no strokes, or every stroke hidden, is empty", () => {
  assert.deepEqual(toRenderStrokes(undefined, palette), []);
  assert.deepEqual(toRenderStrokes([stroke("black", "pen")], palette, new Set([0])), []);
});

test("an unknown colour falls back to the text colour", () => {
  const out = toRenderStrokes([stroke("mauve", "pen")], palette);
  assert.equal(out[0]!.colour, "rgb(33, 36, 41)");
});

test("explicit undefined own palette properties fall back safely without throwing", () => {
  const sparse = { text: undefined, accent: undefined } as unknown as Readonly<
    Record<string, readonly [number, number, number]>
  >;
  const out = toRenderStrokes([stroke("accent", "pen"), stroke("unknown", "highlighter")], sparse);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.colour, "rgb(33, 36, 41)");
  assert.equal(out[1]!.colour, "rgb(33, 36, 41)");
});

test("clamps channels, ignores prototype keys, preserves NaN width and pressures", () => {
  const edgePalette = { ...palette, edge: [1.5, -0.2, 0.5] as const };
  const pressures = [100, 180];
  const src = [
    { points: [0, 0, 1, 1], pressures, width: Number.NaN, colour: "edge", tool: "pen" },
    { points: [2, 2, 3, 3], width: 3, colour: "toString", tool: "highlighter" },
  ];
  const out = toRenderStrokes(src, edgePalette);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.colour, "rgb(255, 0, 128)");
  assert.ok(Number.isNaN(out[0]!.width));
  assert.equal(out[0]!.points, src[0]!.points);
  assert.equal(out[0]!.pressures, pressures);
  assert.equal(out[1]!.colour, "rgb(33, 36, 41)");
  assert.equal(out[1]!.highlighter, true);
});

test("maps 5,000 strokes in order without dropping entries", () => {
  const many = Array.from({ length: 5000 }, (_, i) => stroke(i % 2 === 0 ? "black" : "blue", "pen"));
  const out = toRenderStrokes(many, palette, new Set([0, 4999]));
  assert.equal(out.length, 4998);
  assert.equal(out[0]!.colour, "rgb(0, 0, 255)");
  assert.equal(out[0]!.points, many[1]!.points);
});
