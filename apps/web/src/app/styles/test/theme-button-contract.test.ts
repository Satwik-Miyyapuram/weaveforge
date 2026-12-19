/**
 * A theme paints buttons; it never sizes them (.agents/ui-buttons.md). An
 * uploaded or modded theme sets only the THEME_*_KEYS slots, so every custom
 * property the button rules read must come from those slots, from a stylesheet
 * that loads under every theme, or carry a fallback. And no theme file may set
 * a size token: one set of sizes for every theme, with the 44px finger floor
 * (WCAG 2.5.5, Apple HIG 44pt).
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { THEME_COLOR_KEYS, THEME_FONT_KEYS, THEME_RADIUS_KEYS, type ThemeConfig } from "@weaveforge/core";

import { applyCustomTheme } from "@/lib/theme/theme";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f: string) => readFileSync(path.join(app, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The button rules. */
const BUTTON_SHEETS = ["styles/buttons.css", "styles/states.css"];
/** Load under every theme, so what they define is always there. */
const ALWAYS_LOADED = ["styles/base.css", "styles/states.css", "styles/buttons.css", "styles/brutal.css", "styles/card-tint.css", "themes/common.css"];
/** Theme files: palettes, plus Poster's own stylesheet. */
const THEME_SHEETS = [...readdirSync(path.join(app, "themes")).filter((f) => f.endsWith(".css")).map((f) => `themes/${f}`), "styles/brutal.css"];
/** Size tokens. `--control-radius*` is shape, which a theme may paint. */
const SIZE_TOKEN = /(--control-(?:sm|md|lg|pad|pad-sm)|--touch-min)\s*:/g;

/** Custom properties read with no fallback: `var(--x)`, not `var(--x, …)`. */
export function bareVars(css: string): Set<string> {
  return new Set([...css.matchAll(/var\((--[a-z0-9-]+)\s*\)/g)].map((m) => m[1]!));
}
/** Custom properties a sheet defines. */
export function definedVars(css: string): Set<string> {
  return new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]!));
}

test("the scanners tell a bare read from a fallback and find definitions", () => {
  assert.deepEqual([...bareVars("a{color:var(--x);b:var(--y, red);c:var(--z )}")], ["--x", "--z"]);
  assert.deepEqual([...definedVars(":root{--a: 1px; --b:var(--a)}")], ["--a", "--b"]);
  assert.deepEqual([..."x{--control-lg: 40px; --control-md:1px; --touch-min:44px; --control-radius: 1px}".matchAll(SIZE_TOKEN)].map((m) => m[1]), ["--control-lg", "--control-md", "--touch-min"]);
});

test("a theme that sets only its slots leaves no button property undefined", () => {
  const defined = new Set([
    ...ALWAYS_LOADED.flatMap((f) => [...definedVars(read(f))]),
    ...THEME_COLOR_KEYS.map((k) => `--${k}`),
    ...THEME_FONT_KEYS.map((k) => `--font-${k}`),
    ...THEME_RADIUS_KEYS.map((k) => `--radius-${k}`),
    // next/font sets these on <html> (app/fonts.ts).
    ...[...readFileSync(path.join(app, "fonts.ts"), "utf8").matchAll(/variable: "(--[a-z0-9-]+)"/g)].map((m) => m[1]!),
  ]);
  const missing = BUTTON_SHEETS.flatMap((f) => [...bareVars(read(f))].filter((v) => !defined.has(v)).map((v) => `${f} ${v}`));
  assert.deepEqual(missing, []);
});

test("no theme sets a button size token", () => {
  const hits = THEME_SHEETS.flatMap((f) => [...read(f).matchAll(SIZE_TOKEN)].map((m) => `${f} ${m[1]}`));
  assert.deepEqual(hits, []);
});

test("a theme config that names a size token sets only its paint", () => {
  const set = new Map<string, string>();
  const style = { setProperty: (k: string, v: string) => set.set(k, v), removeProperty: (k: string) => set.delete(k) };
  const g = globalThis as { document?: unknown };
  const before = g.document;
  g.document = { documentElement: { style, dataset: {} } };
  try {
    applyCustomTheme({ vars: { "--accent": "red", "--control-lg": "10px", "--touch-min": "1px" }, motionScale: 1 } as unknown as ThemeConfig);
  } finally {
    g.document = before;
  }
  assert.deepEqual([...set.keys()].sort(), ["--accent", "--motion-scale"]);
});
