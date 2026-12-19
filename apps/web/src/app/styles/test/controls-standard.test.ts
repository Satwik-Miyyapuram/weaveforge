/**
 * Buttons follow the controls standard (Controls standard.html, std.css):
 * 36/28/44 heights and side padding from the density tokens, a 10px soft radius, no border
 * on soft themes, a bevel drawn from the button's own fill, a 2px focus ring 3px
 * out, and disabled at .45 with no shadow. Kept from the app, by choice: the
 * theme's button font, reactive motion, and the hard ink shadows on brutal,
 * brutal-dark and CRT.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

test("sizes: 36/28/44 tall and padded from the density tokens (toolbars keep their width), 13/14/16 type", () => {
  const r = block(states, ROOT);
  assert.equal(decl(r, "--wf-h"), "var(--control-lg)");
  assert.equal(decl(r, "--wf-h-sm"), "var(--control-sm)");
  assert.equal(decl(r, "--wf-h-lg"), "calc(var(--control-lg) + 8px)");
  assert.equal(decl(r, "--wf-px-lg"), "18px");
  assert.equal(decl(r, "--wf-fs-sm"), "13px");
  assert.equal(decl(r, "--wf-fs"), "14px");
  assert.equal(decl(r, "--wf-fs-lg"), "16px");
  assert.match(read("base.css"), /--control-lg:\s*36px/);
});

test("the button, sm and lg take height and padding from the size tokens", () => {
  const base = block(states, /^:root:root \.wf-btn$/);
  assert.equal(decl(base, "min-height"), "var(--wf-h)");
  assert.equal(decl(base, "padding"), "var(--control-pad)");
  assert.equal(decl(base, "gap"), "6px");
  assert.equal(decl(base, "border"), "var(--wf-bw-btn) solid var(--wf-bd)");
  const sm = block(states, /^:root:root \.wf-btn\.wf-sm$/);
  assert.equal(decl(sm, "min-height"), "var(--wf-h-sm)");
  assert.equal(decl(sm, "padding"), "var(--control-pad-sm)");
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
  const raised = ":is(.wf-btn:not(.wf-ghost, .wf-icon), .wf-btn.wf-icon.wf-primary, .wf-select)";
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

const INK = /^:root:root:is\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\)/;

test("phase 2 tokens: chip text lightness, sunken track, field fill, edge line", () => {
  const r = block(states, ROOT);
  assert.equal(decl(r, "--wf-chip-l"), ".38");
  assert.equal(decl(r, "--wf-sunken"), "color-mix(in oklab, var(--text) 6%, var(--bg))");
  assert.equal(decl(r, "--wf-field"), "var(--surface)");
  assert.equal(decl(r, "--wf-edge"), "color-mix(in oklab, var(--text) 16%, transparent)");
  for (const dark of [block(states, SLATE), block(states, /^:root\[data-theme="brutal-dark"\]$/)]) {
    assert.equal(decl(dark, "--wf-chip-l"), ".88");
    assert.equal(decl(dark, "--wf-sunken"), "color-mix(in oklab, #000 22%, var(--bg))");
    assert.equal(decl(dark, "--wf-field"), "color-mix(in oklab, #000 18%, var(--surface))");
  }
});

test("chips are flat: 24 tall, 9% text wash, no border, never raised", () => {
  const c = block(states, /^:root:root \.wf-chip$/);
  assert.equal(decl(c, "--chip-bg"), "color-mix(in oklab, var(--text) 9%, transparent)");
  assert.equal(decl(c, "height"), "24px");
  assert.equal(decl(c, "padding"), "0 10px");
  assert.equal(decl(c, "border"), "0");
  assert.equal(decl(c, "background"), "var(--chip-bg)");
  assert.equal(decl(c, "font-size"), "var(--fs-xs)");
  assert.doesNotMatch(states, /:is\(a, button\)\.wf-chip/);
  assert.equal(decl(block(states, /^:root:root button\.wf-chip:is\(:hover/), "--chip-bg"), "color-mix(in oklab, var(--text) 14%, transparent)");
  const on = block(states, /^:root:root button\.wf-chip\[aria-pressed="true"\]$/);
  assert.equal(decl(on, "--chip-bg"), "var(--accent-soft)");
  assert.equal(decl(on, "box-shadow"), "inset 0 0 0 1.5px var(--accent)");
  assert.equal(decl(block(states, new RegExp(INK.source + / button\.wf-chip\[aria-pressed="true"\]$/.source)), "box-shadow"), "inset 0 0 0 2px var(--wf-line)");
  const f = block(states, /^:root:root \.wf-chip:focus-visible$/);
  assert.equal(decl(f, "outline"), "2px solid var(--wf-focus)");
});

test("segmented is one sunken track; the picked option is raised", () => {
  const t = block(states, /^:root:root \.wf-seg$/);
  assert.equal(decl(t, "gap"), "2px");
  assert.equal(decl(t, "padding"), "3px");
  assert.equal(decl(t, "border-radius"), "calc(var(--wf-rc) + 3px)");
  assert.equal(decl(t, "background"), "var(--wf-sunken)");
  const b = block(states, /^:root:root \.wf-seg > button$/);
  assert.equal(decl(b, "height"), "calc(var(--wf-h) - 6px)");
  assert.equal(decl(b, "padding"), "0 10px");
  assert.equal(decl(b, "border"), "0");
  assert.equal(decl(b, "color"), "var(--muted)");
  assert.equal(decl(b, "background"), "transparent");
  const on = block(states, /^:root:root \.wf-seg > button:is\(\[aria-pressed="true"\], \[aria-checked="true"\], \[aria-selected="true"\]\)$/);
  assert.equal(decl(on, "background-color"), "var(--surface)");
  assert.equal(decl(on, "color"), "var(--text)");
  const ink = block(states, new RegExp(INK.source + / \.wf-seg$/.source));
  assert.equal(decl(ink, "box-shadow"), "inset 0 0 0 var(--wf-bw) var(--wf-line)");
  const inkOn = block(states, new RegExp(INK.source + / \.wf-seg > button:is\(\[aria-pressed/.source));
  assert.equal(decl(inkOn, "background-color"), "var(--wf-line)");
  assert.equal(decl(inkOn, "color"), "var(--surface)");
});

test("a picked tool wears the soft accent wash; CRT keeps the accent fill with ink", () => {
  const on = block(states, /^:root:root \.wf-tool:is\(\[aria-pressed="true"\], \[aria-checked="true"\]\)$/);
  assert.equal(decl(on, "background-color"), "var(--accent-soft)");
  assert.equal(decl(on, "color"), "var(--text)");
  const crt = block(states, /^:root:root\[data-theme="crt"\] \.wf-tool:is\(\[aria-pressed="true"\], \[aria-checked="true"\]\)$/);
  assert.equal(decl(crt, "background-color"), "var(--accent)");
  assert.equal(decl(crt, "color"), "var(--accent-fg)");
});

test("inputs are sunken: field fill, no border, a 1px edge, 2px focus outline", () => {
  const i = block(states, /^:root:root :is\(\.wf-input, \.themed-input[^{]*\.pdf-reader-pop-input\)$/);
  assert.equal(decl(i, "min-height"), "var(--wf-h)");
  assert.equal(decl(i, "border"), "0");
  assert.equal(decl(i, "background"), "var(--wf-field)");
  assert.equal(decl(i, "box-shadow"), "var(--wf-field-rest)");
  assert.equal(decl(block(states, ROOT), "--wf-field-rest"), "inset 0 0 0 1px var(--wf-edge), inset 0 1px 2px color-mix(in oklab, var(--text) 6%, transparent)");
  assert.equal(decl(block(states, HARD), "--wf-field-rest"), "inset 0 0 0 var(--wf-bw) var(--wf-line)");
  const f = block(states, /^:root:root :is\(\.wf-input[^{]*\):is\(:focus, \[data-force~="focus"\]\)$/);
  assert.equal(decl(f, "outline"), "2px solid var(--wf-focus)");
  assert.equal(decl(f, "outline-offset"), "1px");
});

test("the switch is a 36x20 track with a white thumb; ink themes ring it", () => {
  const t = block(states, /^:root:root \.wf-toggle$/);
  assert.equal(decl(t, "--wf-track"), "color-mix(in oklab, var(--text) 26%, var(--surface))");
  assert.equal(decl(t, "border"), "0");
  assert.equal(decl(t, "background"), "var(--wf-track)");
  const th = block(states, /^:root:root \.wf-toggle::before$/);
  assert.equal(decl(th, "width"), "16px");
  assert.equal(decl(th, "background"), "#fff");
  assert.equal(decl(block(states, /^:root:root \.wf-toggle:checked::before$/), "translate"), "16px 0");
  const ink = block(states, new RegExp(INK.source + / \.wf-toggle$/.source));
  assert.equal(decl(ink, "--wf-track"), "var(--surface2)");
  assert.equal(decl(ink, "box-shadow"), "inset 0 0 0 var(--wf-bw) var(--wf-line)");
});

test("tab focus is the 2px ring", () => {
  assert.equal(decl(block(states, /^:root:root \.wf-tab:is\(:focus-visible/), "outline"), "2px solid var(--wf-focus)");
});

const SOFT_ENTITY = ':root:root:root:not([data-theme="brutal"], [data-theme="brutal-dark"], [data-theme="crt"]) .card.entity-card:not(.paper-card)';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const CLICKABLE = ':is([role="presentation"], [role="button"]:not(.entity-card--nested, .section-item))';

test("a soft entity card wears the std card bevel from its own tinted fill", () => {
  const c = block(states, new RegExp(`^${esc(SOFT_ENTITY)}$`));
  assert.equal(decl(c, "--wf-fill"), "var(--card-tint, var(--surface))");
  assert.equal(decl(c, "--wf-sh"), "oklch(from var(--wf-fill) calc(l * 0.35) min(0.15, c) h)");
  assert.match(decl(c, "--wf-card-rest") ?? "", /^inset 0 1px 0\.5px var\(--wf-hi\), inset 0 -1px 0\.5px var\(--wf-lo\), 0 1px 3px .*0 8px 20px -10px/);
  assert.match(decl(c, "--wf-card-up") ?? "", /0 2px 5px .*0 14px 30px -14px .*calc\(var\(--wf-s2\) \* 2\)/);
  assert.match(decl(c, "--wf-card-down") ?? "", /^inset 0 1px 1\.5px var\(--wf-lo\)/);
  assert.equal(decl(c, "box-shadow"), "var(--wf-card-rest)");
  // The outline goes, except where the status border is the tint.
  const b = block(states, new RegExp(`^${esc(SOFT_ENTITY.replace('"crt"])', '"crt"], [data-tint="border"])'))}$`));
  assert.equal(decl(b, "border-color"), "transparent");
});

test("a clickable soft entity card lifts 2px without changing fill and presses 1px down", () => {
  const h = block(states, new RegExp(`^${esc(SOFT_ENTITY + CLICKABLE)}:is\\(:hover, \\[data-force~="hover"\\]\\)$`));
  assert.equal(decl(h, "translate"), "0 -2px");
  assert.equal(decl(h, "box-shadow"), "var(--wf-card-up)");
  assert.equal(decl(h, "background-color"), "var(--wf-fill)");
  const p = block(states, new RegExp(`^${esc(SOFT_ENTITY + CLICKABLE)}:is\\(:active, \\[data-force~="active"\\]\\)$`));
  assert.equal(decl(p, "translate"), "0 1px");
  assert.equal(decl(p, "box-shadow"), "var(--wf-card-down)");
});

test("a selected card wears the focus ring; ink themes clear the offset shadow", () => {
  const s = block(states, /^:root:root \.entity-card:is\(\[aria-selected="true"\], \[aria-current="true"\]\)$/);
  assert.equal(decl(s, "outline"), "2px solid var(--wf-focus)");
  assert.equal(decl(s, "outline-offset"), "3px");
  const ink = block(states, new RegExp(INK.source + / \.entity-card:is\(\[aria-selected="true"\], \[aria-current="true"\]\)$/.source));
  assert.equal(decl(ink, "outline-offset"), "calc(var(--wf-depth) + 3px)");
});

test("a tag chip on a status card is a faint text wash", () => {
  const t = block(states, /^:root:root \.card\.entity-card\[data-status\] \.wf-chip:not\(\[data-status\]\)$/);
  assert.equal(decl(t, "background"), "color-mix(in oklab, var(--text) 8%, transparent)");
});

const BAR = ":root:root .ink-bar:not(.is-focus .ink-bar)";

test("ink bar groups are flat, split by short std dividers that take no space", () => {
  const g = block(states, new RegExp(`^${esc(BAR)} \\.ink-bar-group$`));
  assert.equal(decl(g, "background"), "none");
  assert.equal(decl(g, "border-color"), "transparent");
  assert.equal(decl(g, "position"), "relative");
  const d = block(states, new RegExp(`^${esc(BAR)} > \\* \\+ \\.ink-bar-group::before$`));
  assert.equal(decl(d, "position"), "absolute");
  assert.equal(decl(d, "width"), "1px");
  assert.equal(decl(d, "height"), "22px");
  assert.equal(decl(d, "background"), "var(--wf-edge)");
  const ink = block(states, new RegExp(INK.source + ` ${esc(".ink-bar > * + .ink-bar-group::before")}$`));
  assert.equal(decl(ink, "width"), "2px");
  assert.equal(decl(ink, "background"), "color-mix(in oklab, var(--wf-line) 35%, transparent)");
});

const SHEET = ":root:root .modal:not(.modal--palette, .quick-open)";
const SHEETS = ":root:root :is(.modal:not(.modal--palette, .quick-open), .popover-panel:not(.title-bar-menu), .pdf-reader-ref-popover, .graph-edge-popover)";

test("a phone sheet takes the std radius, lift shadow, padding and handle; ink themes swap the shadow for an ink top edge", () => {
  const s = block(states, new RegExp(`^${esc(SHEETS)}$`));
  assert.equal(decl(s, "border-radius"), "var(--r-card) var(--r-card) 0 0");
  assert.equal(decl(s, "box-shadow"), "0 -8px 30px color-mix(in oklab, #000 18%, transparent)");
  const m = block(states, new RegExp(`^${esc(SHEET)}$`));
  assert.equal(decl(m, "gap"), "16px");
  assert.equal(decl(m, "padding"), "8px 20px calc(24px + env(safe-area-inset-bottom))");
  const h = block(states, new RegExp(`^${esc(SHEET)}::before$`));
  assert.equal(decl(h, "width"), "36px");
  assert.equal(decl(h, "height"), "4px");
  assert.equal(decl(h, "background"), "color-mix(in oklab, var(--text) 22%, transparent)");
  const t = block(states, new RegExp(`^${esc(SHEET)} \\.modal-head h3$`));
  assert.equal(decl(t, "font-size"), "var(--fs-h2)");
  assert.equal(decl(t, "font-weight"), "700");
  assert.equal(decl(t, "font-family"), undefined, "the theme font stays");
  const ink = block(states, new RegExp(INK.source + ` ${esc(SHEETS.slice(":root:root ".length))}$`));
  assert.equal(decl(ink, "box-shadow"), "none");
  assert.equal(decl(ink, "border-top"), "var(--wf-bw) solid var(--wf-line)");
});

const MARK = ".empty-mark:not(:has(> .empty-logo))";

test("a first-run empty state is the std focal state: accent tile, big heading, muted body", () => {
  const tile = block(states, new RegExp(`^:root:root:root ${esc(MARK)}$`));
  assert.equal(decl(tile, "width"), "72px");
  assert.equal(decl(tile, "height"), "72px");
  assert.equal(decl(tile, "border-radius"), "var(--r-card)");
  assert.equal(decl(tile, "background"), "color-mix(in oklab, var(--accent) 16%, var(--surface))");
  assert.equal(decl(tile, "color"), "var(--accent)");
  const icon = block(states, /^:root:root:root \.empty-mark :is\(\.nav-icon, \.vicon, svg\)$/);
  assert.equal(decl(icon, "width"), "32px");
  const h = block(states, /^:root:root:root \.empty-title$/);
  assert.equal(decl(h, "font-size"), "28px");
  assert.equal(decl(h, "font-weight"), "700");
  assert.equal(decl(h, "font-family"), undefined, "the theme font stays");
  const p = block(states, /^:root:root:root \.empty--first-run \.empty-body$/);
  assert.equal(decl(p, "font-size"), "var(--fs-lg)");
  assert.equal(decl(p, "color"), "var(--muted)");
  const ink = block(states, new RegExp(`^:root:root:root:is\\(\\[data-theme="brutal"\\], \\[data-theme="brutal-dark"\\], \\[data-theme="crt"\\]\\) ${esc(MARK)}$`));
  assert.equal(decl(ink, "box-shadow"), "inset 0 0 0 var(--wf-bw) var(--wf-line)");
  assert.equal(decl(ink, "background"), "var(--accent-soft)");
  const crt = block(states, /^:root:root:root:root\[data-theme="crt"\] \.empty-title$/);
  assert.equal(decl(crt, "font-size"), "40px");
});

test("a filled danger button's text reads on its fill in every theme (3:1, the sweep's bar)", () => {
  const themes = path.join(styles, "..", "themes");
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  for (const f of readdirSync(themes).filter((n) => n.endsWith(".css"))) {
    const css = readFileSync(path.join(themes, f), "utf8");
    const get = (prop: string) => css.match(new RegExp(`${prop}:\\s*(#[0-9a-fA-F]{6})\\b`))?.[1];
    const fill = get("--danger-fill") ?? get("--s-danger");
    const fg = get("--danger-fg") ?? get("--accent-fg");
    if (!fill || !fg) continue;
    const [a, b] = [lum(fill), lum(fg)];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    assert.ok(ratio >= 3, `${f}: ${fg} on ${fill} is ${ratio.toFixed(2)}:1`);
  }
});
