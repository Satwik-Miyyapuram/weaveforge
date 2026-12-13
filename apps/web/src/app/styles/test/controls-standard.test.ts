/**
 * Buttons follow the controls standard (Controls standard.html, std.css):
 * 36/32/44 heights with 14/12/18 side padding, a 10px soft radius, no border
 * on soft themes, a bevel drawn from the button's own fill, a 2px focus ring 3px
 * out, and disabled at .45 with no shadow. Kept from the app, by choice: the
 * theme's button font, reactive motion, and the hard ink shadows on brutal,
 * brutal-dark and CRT.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(path.join(styles, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const states = read("states.css");

function block(css: string, selector: RegExp): string {
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.test(sel.trim())) return body;
  }
  return "";
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();

const ROOT = /^:root$/;
const SLATE = /^:root:is\(\[data-theme="dark"\]/;
const POSTER = /^:root:is\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\]\)$/;
const CRT = /^:root\[data-theme="crt"\]$/;
const HARD = /^:root:root:is\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\)$/;
const SOFT_BTN = /^:root:root:root:not\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\) \.wf-btn$/;
const SOFT_CARD = /^:root:root:root:not\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\) \.wf-card$/;

test("sizes: 36/32/44 tall from the density token, 14/12/18 padding, 13/14/16 type", () => {
  const r = block(states, ROOT);
  assert.equal(decl(r, "--wf-h"), "var(--control-lg)");
  assert.equal(decl(r, "--wf-h-sm"), "calc(var(--control-lg) - 4px)");
  assert.equal(decl(r, "--wf-h-lg"), "calc(var(--control-lg) + 8px)");
  assert.equal(decl(r, "--wf-px"), "14px");
  assert.equal(decl(r, "--wf-px-sm"), "12px");
  assert.equal(decl(r, "--wf-px-lg"), "18px");
  assert.equal(decl(r, "--wf-fs-sm"), "13px");
  assert.equal(decl(r, "--wf-fs"), "14px");
  assert.equal(decl(r, "--wf-fs-lg"), "16px");
  assert.match(read("base.css"), /--control-lg:\s*36px/);
});

test("the button, sm and lg take height and padding from the size tokens", () => {
  const base = block(states, /^:root:root \.wf-btn$/);
  assert.equal(decl(base, "min-height"), "var(--wf-h)");
  assert.equal(decl(base, "padding"), "0 var(--wf-px)");
  assert.equal(decl(base, "gap"), "8px");
  assert.equal(decl(base, "border"), "var(--wf-bw-btn) solid var(--wf-bd)");
  const sm = block(states, /^:root:root \.wf-btn\.wf-sm$/);
  assert.equal(decl(sm, "min-height"), "var(--wf-h-sm)");
  assert.equal(decl(sm, "padding"), "0 var(--wf-px-sm)");
  assert.equal(decl(sm, "gap"), "6px");
  const lg = block(states, /^:root:root \.wf-btn\.wf-lg$/);
  assert.equal(decl(lg, "min-height"), "var(--wf-h-lg)");
  assert.equal(decl(lg, "padding"), "0 var(--wf-px-lg)");
  assert.equal(decl(lg, "font-size"), "var(--wf-fs-lg)");
  assert.equal(decl(lg, "gap"), "10px");
});

test("icon buttons are squares of the button height; their glyphs 16px, 18px on lg", () => {
  const icon = block(states, /^:root:root \.wf-btn\.wf-icon$/);
  assert.equal(decl(icon, "width"), "var(--wf-h)");
  assert.equal(decl(icon, "height"), "var(--wf-h)");
  assert.equal(decl(icon, "padding"), "0");
  assert.equal(decl(block(states, /^:root:root \.wf-btn\.wf-icon\.wf-sm$/), "width"), "var(--wf-h-sm)");
  assert.equal(decl(block(states, /^:root:root \.wf-btn\.wf-icon\.wf-lg$/), "width"), "var(--wf-h-lg)");
  // Only icon buttons: a caret or title-bar glyph inside a text button keeps its own size.
  assert.equal(decl(block(states, /^:root:root \.wf-btn\.wf-icon svg$/), "width"), "16px");
  assert.equal(decl(block(states, /^:root:root \.wf-btn\.wf-icon\.wf-lg svg$/), "width"), "18px");
});

test("soft themes: 10px radius, no button border; ink themes keep their border and radius", () => {
  const r = block(states, ROOT);
  assert.equal(decl(r, "--wf-rc"), "10px");
  assert.equal(decl(r, "--wf-bw-btn"), "0px");
  assert.equal(decl(block(states, HARD), "--wf-bw-btn"), "var(--wf-bw)");
  assert.equal(decl(block(states, POSTER), "--wf-rc"), "6px");
  assert.equal(decl(block(states, CRT), "--wf-rc"), "8px");
});

test("type per theme: brutal 700, CRT 18/20/22 at 400, every theme keeps its button font", () => {
  assert.equal(decl(block(states, POSTER), "--wf-fw"), "700");
  const crt = block(states, CRT);
  assert.equal(decl(crt, "--wf-fs-sm"), "18px");
  assert.equal(decl(crt, "--wf-fs"), "20px");
  assert.equal(decl(crt, "--wf-fs-lg"), "22px");
  assert.equal(decl(crt, "--wf-fw"), "400");
  assert.equal(decl(crt, "--wf-fs-ghost"), undefined, "ghost type matches the button");
  assert.match(decl(block(states, ROOT), "--wf-font") ?? "", /^var\(--btn-font,/);
  assert.match(decl(crt, "--wf-font") ?? "", /^var\(--btn-font,/);
});

test("bevel strength: light themes .035/.045 at shadow 1, dark themes .05/.035 at 2.6", () => {
  const r = block(states, ROOT);
  assert.equal(decl(r, "--wf-bev-hi"), ".035");
  assert.equal(decl(r, "--wf-bev-lo"), ".045");
  assert.equal(decl(r, "--wf-sh-k"), "1");
  const s = block(states, SLATE);
  assert.equal(decl(s, "--wf-bev-hi"), ".05");
  assert.equal(decl(s, "--wf-bev-lo"), ".035");
  assert.equal(decl(s, "--wf-sh-k"), "2.6");
});

test("soft buttons draw the bevel from their own fill and feed it to the unified motion", () => {
  const b = block(states, SOFT_BTN);
  assert.equal(decl(b, "--wf-fill"), "var(--wf-bg)");
  assert.equal(decl(b, "--wf-hi"), "oklch(from var(--wf-fill) min(1, calc(l + var(--wf-bev-hi))) c h)");
  assert.equal(decl(b, "--wf-lo"), "oklch(from var(--wf-fill) max(0, calc(l - var(--wf-bev-lo))) c h)");
  assert.equal(decl(b, "--wf-sh"), "oklch(from var(--wf-fill) calc(l * 0.35) min(0.15, c) h)");
  assert.equal(decl(b, "--wf-s1"), "calc(var(--wf-sh-k) * 9%)");
  assert.equal(decl(b, "--wf-s2"), "calc(var(--wf-sh-k) * 12%)");
  const mix = (pct: string) => `color-mix(in oklab, var(--wf-sh) ${pct}, transparent)`;
  assert.equal(decl(b, "--u-rest"), `inset 0 1px 0.5px var(--wf-hi), inset 0 -1px 0.5px var(--wf-lo), 0 1px 2px ${mix("var(--wf-s1)")}, 0 2px 6px -2px ${mix("var(--wf-s2)")}`);
  assert.equal(decl(b, "--u-up"), `inset 0 1px 0.5px var(--wf-hi), inset 0 -1px 0.5px var(--wf-lo), 0 2px 3px ${mix("var(--wf-s1)")}, 0 6px 14px -6px ${mix("calc(var(--wf-s2) * 1.6)")}`);
  assert.equal(decl(b, "--u-press"), `inset 0 1px 1px var(--wf-lo), inset 0 -1px 0.5px color-mix(in oklab, var(--wf-hi) 50%, transparent), 0 0 1px ${mix("var(--wf-s1)")}`);
  // Root-level --u-* resolve on :root, so the bevel must be set on the element itself.
  assert.ok(states.indexOf("--wf-fill: var(--wf-bg)") > states.indexOf("@property --u-x"), "bevel sits after the unified motion");
});

test("soft cards wear the card bevel and press 1px", () => {
  const c = block(states, SOFT_CARD);
  assert.equal(decl(c, "--wf-fill"), "var(--surface)");
  assert.match(decl(c, "box-shadow") ?? "", /^inset 0 1px 0\.5px var\(--wf-hi\), inset 0 -1px 0\.5px var\(--wf-lo\), 0 1px 3px /);
  assert.equal(decl(block(states, ROOT), "--wf-press-card"), "var(--wf-press)");
  assert.equal(decl(block(states, ROOT), "--wf-press"), "1px");
});

test("ghost buttons on soft themes fill with the surface on hover", () => {
  const h = block(states, /^:root:root:root:not\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\) \.wf-btn:is\(\.wf-ghost, \.wf-icon\):not\(\.wf-primary, \.wf-danger\):is\(:hover/);
  assert.equal(decl(h, "--wf-bg"), "var(--surface)");
});

test("focus: one 2px ring 3px out, accent at 60%; ink themes ring in ink outside the shadow", () => {
  assert.equal(decl(block(states, ROOT), "--wf-focus"), "color-mix(in oklab, var(--accent) 60%, transparent)");
  assert.equal(decl(block(states, ROOT), "--wf-focus-off"), "3px");
  assert.equal(decl(block(states, HARD), "--wf-focus-off"), "calc(var(--wf-depth) + 3px)");
  for (const sel of [POSTER, CRT]) assert.equal(decl(block(states, sel), "--wf-focus"), "var(--wf-line)");
  const ring = block(states, /^:root:root :is\(\.wf-btn, \.wf-link,[^{]*:focus-visible/);
  assert.equal(decl(ring, "outline"), "2px solid var(--wf-focus)");
  assert.equal(decl(ring, "outline-offset"), "var(--wf-focus-off)");
});

test("disabled: .45, no shadow; ink themes sit pressed onto the shadow spot", () => {
  assert.match(states, /:is\(:disabled, \[aria-disabled="true"\]\) \{\s*opacity: \.45; cursor: not-allowed;/);
  const raised = ":is(.wf-btn:not(.wf-ghost, .wf-icon), .wf-btn.wf-icon.wf-primary, :is(a, button).wf-chip, .wf-select)";
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const soft = block(states, new RegExp(`^:root:root:root ${esc(raised)}:is\\(:disabled, \\[aria-disabled="true"\\]\\)$`));
  assert.equal(decl(soft, "--u-d"), "0px");
  assert.equal(decl(soft, "box-shadow"), "var(--wf-sh-flat)");
  const ink = block(states, new RegExp(`^:root:root:root:is\\(\\[data-theme="brutal"\\], \\[data-theme="brutal-dark"\\], \\[data-theme="crt"\\]\\) ${esc(raised)}:is\\(:disabled, \\[aria-disabled="true"\\]\\)$`));
  assert.equal(decl(ink, "--u-x"), "var(--wf-depth)");
  assert.equal(decl(ink, "--u-y"), "var(--wf-depth)");
});

test("danger: red fill on any raised button, red ink on ghost and icon", () => {
  const fill = block(states, /^:root:root \.wf-btn\.wf-danger:not\(\.wf-ghost, \.wf-icon\)$/);
  assert.equal(decl(fill, "--wf-bg"), "var(--wf-danger-fill)");
  assert.equal(decl(fill, "--wf-fg"), "var(--wf-danger-fg)");
  const hover = block(states, /^:root:root \.wf-btn\.wf-danger:is\(\.wf-ghost, \.wf-icon\):not\(\.wf-primary\):is\(:hover/);
  assert.equal(decl(hover, "--wf-bg"), "var(--wf-danger-soft)");
});

test("a toggled button (aria-pressed) fills with the soft accent", () => {
  const p = block(states, /^:root:root \.wf-btn\[aria-pressed="true"\]:not\(\.wf-primary, \.wf-danger\)$/);
  assert.equal(decl(p, "--wf-bg"), "var(--accent-soft)");
  assert.equal(decl(p, "--wf-fg"), "var(--text)");
});

test("the hard ink tier stays on brutal, brutal-dark and CRT", () => {
  const h = block(states, HARD);
  assert.equal(decl(h, "--wf-depth"), "3px");
  assert.equal(decl(h, "--wf-sh-rest"), "var(--wf-depth) var(--wf-depth) 0 var(--wf-sh-ink)");
});

test("buttons.css floors heights at the size tokens", () => {
  const b = read("buttons.css");
  assert.match(b, /\.wf-btn \{[^}]*min-height: var\(--wf-h\);/);
  assert.match(b, /\.wf-btn\.wf-sm \{[^}]*min-height: var\(--wf-h-sm\);/);
});
