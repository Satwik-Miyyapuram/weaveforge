/**
 * State and status chips print dark ink (#12110f) on a solid hue. Only light,
 * dark, CRT and the poster themes shipped that hue, so every other theme fell
 * back to its dark neutral well (amoled "119 skimmed": dark on dark) or, on a
 * tinted card, to light text on a bright pill. rules.css now derives a chip from
 * each theme's own status hues; these check every theme's chip clears 4.5:1.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f: string) => readFileSync(path.join(app, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = read("styles/rules.css");

const LIGHT = ["confetti-light", "honey", "latte", "light", "pastel-light", "vivid-light"];
const DARK = ["amoled", "confetti-dark", "contrast", "dracula", "mocha", "pastel-dark", "vivid-dark"];
const OWN = ["brutal", "brutal-dark", "crt"];
// chip -> the theme status hue it is drawn from
const HUES: Record<string, string> = { "to-read": "warn", reading: "info", read: "good", danger: "danger", skimmed: "danger" };
const INK = [0x12, 0x11, 0x0f];

function block(css: string, selector: string): string {
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.trim() === selector) return body;
  }
  return "";
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c: number[]) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
};
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** Evaluates `var(--s-x)` or `color-mix(in srgb, var(--s-x) N%, #fff)` against one theme's hues. */
function resolve(expr: string, theme: string): number[] {
  const own = (name: string) => {
    const v = read(`themes/${theme}.css`).match(new RegExp(`--s-${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    assert.ok(v, `${theme} has --s-${name}`);
    return hex(v);
  };
  const plain = expr.match(/^var\(--s-(\w+)\)$/);
  if (plain) return own(plain[1]!);
  const mix = expr.match(/^color-mix\(in srgb, var\(--s-(\w+)\) (\d+)%, #fff\)$/);
  assert.ok(mix, `chip expression is one this test can measure: ${expr}`);
  const p = Number(mix[2]) / 100;
  return own(mix[1]!).map((c) => Math.round(c * p + 255 * (1 - p)));
}

const lightSel = `:where(${LIGHT.map((t) => `:root[data-theme="${t}"]`).join(", ")})`;

test("dark themes draw each chip from their own status hue", () => {
  const body = block(rules, ":where(:root)");
  for (const [chip, hue] of Object.entries(HUES)) {
    const expr = decl(body, `--chip-${chip}`);
    assert.ok(expr?.includes(`var(--s-${hue})`), `--chip-${chip} uses --s-${hue}`);
    for (const t of DARK) assert.ok(ratio(resolve(expr!, t), INK) >= 4.5, `${t} --chip-${chip} ${ratio(resolve(expr!, t), INK).toFixed(2)}`);
  }
});

test("light themes lighten their status hue so the dark ink reads", () => {
  const body = block(rules, lightSel);
  assert.ok(body, `rules.css has ${lightSel}`);
  for (const [chip, hue] of Object.entries(HUES)) {
    const expr = decl(body, `--chip-${chip}`);
    assert.ok(expr?.includes(`var(--s-${hue})`), `--chip-${chip} uses --s-${hue}`);
    for (const t of LIGHT) assert.ok(ratio(resolve(expr!, t), INK) >= 4.5, `${t} --chip-${chip} ${ratio(resolve(expr!, t), INK).toFixed(2)}`);
  }
});

test("every theme has a chip palette: derived, or its own", () => {
  const themes = readFileSync(path.join(app, "themes", "index.css"), "utf8").match(/[\w-]+(?=\.css)/g) ?? [];
  assert.ok(themes.length >= 17, "themes/index.css lists the themes");
  for (const t of themes.filter((t) => !["index", "common"].includes(t))) {
    const own = OWN.includes(t) && /--chip-reading:\s*#/.test(read(`themes/${t}.css`));
    assert.ok(LIGHT.includes(t) || DARK.includes(t) || own || t === "dark", `${t} gets a chip palette`);
  }
});

test("derived chips also derive their card tints", () => {
  const body = block(rules, ":where(:root)");
  for (const chip of Object.keys(HUES)) {
    assert.match(decl(body, `--tint-${chip}`) ?? "", new RegExp(`var\\(--chip-${chip}\\)`), `--tint-${chip}`);
  }
});

test("a solid pill on a tinted card prints the status ink, not the page background", () => {
  const tint = read("styles/card-tint.css");
  const body = block(tint, ':root[data-tint="full"]:not([data-theme="brutal"], [data-theme="brutal-dark"], [data-theme="crt"]) .card.entity-card[data-status] :is(.status[class*="status-"], .wf-select[data-status])');
  assert.equal(decl(body, "color"), "var(--status-ink)");
});
