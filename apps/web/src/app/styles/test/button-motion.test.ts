/**
 * One look and one motion for every button kind (the unified-buttons proposal).
 *
 * The button moves, its shadow never does. Hover lifts the button by
 * (--wf-lift-x, --wf-lift) and grows the shadow by the same amount, so the
 * shadow's spot on the page stays put; press moves the button by the rest
 * offset, exactly onto the shadow. The shadow keeps one colour in every state.
 *
 * Quiet buttons (ghost, icon, red-tint) pop out on hover in every theme, with
 * the same frame and shadow as a normal button. Every control shares one focus
 * ring, the chip's × is red like every close, and the switch's track darkens
 * on press like any pressed button.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(path.join(styles, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const states = read("states.css");

/** The declaration block of the first rule whose selector matches. */
function block(css: string, selector: RegExp): string {
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.test(sel.trim())) return body;
  }
  return "";
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
/** "3px 3px 0 #2b222b" -> { x: 3, y: 3, colour: "#2b222b" } */
function hard(shadow: string | undefined) {
  const m = shadow?.match(/^(-?\d+)px (-?\d+)px 0 (.+)$/);
  assert.ok(m, `not a hard shadow: ${shadow}`);
  return { x: Number(m[1]), y: Number(m[2]), colour: m[3] };
}

test("the sideways lift is a token, zero by default and under reduced motion", () => {
  assert.equal(decl(block(states, /^:root$/), "--wf-lift-x"), "0px");
  assert.equal(decl(block(states, /^:root$/), "--wf-press-card-x"), "0px", "soft cards press straight down");
  const reduced = states.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(reduced, /--wf-lift-x: 0px/);
  assert.match(reduced, /--wf-lift: 0px/);
});

// Brutal and CRT: one depth for controls, the theme's card depth for cards,
// one rise for both. Lift, press and every shadow derive from those, so no
// button sits at a different height and the travel is never a loose number.
const HARD = /^:root:root:is\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\)$/;
const POSTER = /^:root:is\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\]\)$/;
const CRT = /^:root\[data-theme="crt"\]$/;

test("hard themes: controls 3px deep, rise 2px; lift, press and shadows derive from them", () => {
  const h = block(states, HARD);
  assert.equal(decl(h, "--wf-depth"), "3px");
  assert.equal(decl(h, "--wf-depth-card"), "5px");
  assert.equal(decl(h, "--wf-rise"), "2px");
  assert.equal(decl(h, "--wf-lift-x"), "calc(-1 * var(--wf-rise))");
  assert.equal(decl(h, "--wf-lift"), "calc(-1 * var(--wf-rise))");
  assert.equal(decl(h, "--wf-press"), "var(--wf-depth)", "press lands the button on its shadow");
  assert.equal(decl(h, "--wf-press-card"), "var(--wf-depth-card)", "press lands the card on its shadow");
  assert.equal(decl(h, "--wf-press-card-x"), "var(--wf-press-card)", "hard cards press diagonally onto the shadow");
  assert.equal(decl(h, "--wf-sh-rest"), "var(--wf-depth) var(--wf-depth) 0 var(--wf-sh-ink)");
  assert.equal(decl(h, "--wf-sh-up"), "calc(var(--wf-depth) + var(--wf-rise)) calc(var(--wf-depth) + var(--wf-rise)) 0 var(--wf-sh-ink)");
  assert.equal(decl(h, "--wf-sh-card"), "var(--wf-depth-card) var(--wf-depth-card) 0 var(--wf-sh-ink)");
  assert.equal(decl(h, "--wf-sh-card-up"), "calc(var(--wf-depth-card) + var(--wf-rise)) calc(var(--wf-depth-card) + var(--wf-rise)) 0 var(--wf-sh-ink)");
  assert.equal(decl(h, "--wf-sh-flat"), "0 0 0 var(--wf-sh-ink)", "flat keeps the ink, so press never fades the shadow");
});

test("card depth is the theme's own card shadow; the shadow ink is the theme's line", () => {
  assert.equal(hard(decl(block(read("../themes/brutal.css"), /^\[data-theme="brutal"\]$/), "--sh-card")).x, 5);
  assert.equal(hard(decl(block(read("../themes/crt.css"), /^\[data-theme="crt"\]$/), "--sh-card")).x, 6);
  assert.equal(decl(block(states, /^:root:root\[data-theme="crt"\]$/), "--wf-depth-card"), "6px");
  assert.equal(decl(block(states, POSTER), "--wf-sh-ink"), "var(--wf-line)");
  assert.equal(decl(block(states, CRT), "--wf-sh-ink"), "#2b222b");
  assert.doesNotMatch(states, /#12466e/, "not the old blue");
  for (const sel of [POSTER, CRT]) {
    const b = block(states, sel);
    for (const t of ["--wf-press", "--wf-sh-rest", "--wf-sh-up", "--wf-lift"]) assert.equal(decl(b, t), undefined, `${sel}: ${t} is derived, not set`);
  }
});

test("reactive motion raises the rise, not the lift, so it cannot undo the derived lift", () => {
  const reactive = block(states, /^:root\[data-motion="reactive"\]$/);
  assert.equal(decl(reactive, "--wf-rise"), "2px");
  assert.equal(decl(reactive, "--wf-lift"), undefined);
  assert.equal(decl(block(states, /^:root$/), "--wf-lift"), "calc(-1 * var(--wf-rise))");
  const reduced = states.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(reduced, /--wf-rise: 0px/);
});

test("press and flat looks keep an ink shadow (no `none`), so nothing fades to the background", () => {
  for (const f of ["states.css", "nav.css"]) {
    for (const [, sel = "", body = ""] of read(f).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/:active|\.wf-ghost|\.wf-icon|aria-expanded/.test(sel)) assert.doesNotMatch(body, /box-shadow: none/, `${f}: ${sel.trim().slice(0, 120)}`);
    }
  }
});

test("a raise moves and grows its shadow on one curve, so the shadow never drifts", () => {
  for (const f of ["states.css", "nav.css"]) {
    for (const [, t = ""] of read(f).matchAll(/transition:\s*([^;}]*translate [^;}]*)/g)) {
      const ease = (p: string) => t.match(new RegExp(`${p} var\\(--wf-t[a-z-]*\\) (var\\([^)]+\\))`))?.[1];
      if (!/box-shadow/.test(t)) continue;
      assert.ok(ease("translate"), `${f}: no translate timing in ${t.slice(0, 80)}`);
      assert.equal(ease("box-shadow"), ease("translate"), `${f}: ${t.slice(0, 120)}`);
    }
  }
});

test("a primary icon with the danger tone is red, at rest and on hover or press", () => {
  const rest = block(states, /^:root:root \.wf-btn\.wf-icon\.wf-primary\.wf-danger,/);
  assert.equal(decl(rest, "--wf-bg"), "var(--wf-danger-fill)");
  assert.equal(decl(rest, "--wf-bd"), "var(--wf-danger-fill)");
  assert.match(states, /\.wf-btn\.wf-icon\.wf-primary\.wf-danger:is\(:hover, :active, \[data-force\]\)/);
});

test("every hover moves the button sideways too, and every press goes the full way", () => {
  // Cards are not buttons: they keep their own small motion.
  const buttons = states.split("\n").filter((l) => !l.includes(".wf-card")).join("\n");
  assert.doesNotMatch(buttons, /translate: 0 var\(--wf-lift\)/);
  assert.doesNotMatch(buttons, /translate: calc\(var\(--wf-press\) \* \.67\)/);
  assert.ok((states.match(/translate: var\(--wf-lift-x\) var\(--wf-lift\)/g) ?? []).length >= 3);
});

test("quiet buttons pop out on hover with the raised shadow, like every button", () => {
  for (const [, sel = "", body = ""] of states.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/:hover/.test(sel)) assert.doesNotMatch(body, /box-shadow: var\(--wf-sh-rest\)/, sel.slice(0, 120));
  }
});

test("tabs share the focus ring: 3px, 2px outside", () => {
  const tabFocus = block(states, /\.wf-tab:is\(:focus-visible/);
  assert.equal(decl(tabFocus, "outline-offset"), "2px");
});

test("the chip's × is red, and its focus ring goes round the whole chip", () => {
  assert.equal(decl(block(states, /^:root:root \.wf-chip-x$/), "color"), "var(--wf-danger)");
  assert.match(states, /\.wf-chip:has\(> \.wf-chip-x:is\(:focus-visible[^{]*\{[^}]*outline: 2px solid var\(--wf-focus\); outline-offset: 2px/);
  assert.match(states, /\.wf-chip-x:is\(:focus-visible[^{]*\{[^}]*outline: none/);
});

test("the switch is a bare track (no input padding) and its track darkens on press", () => {
  const base = block(states, /^:root:root \.wf-toggle$/);
  assert.equal(decl(base, "padding"), "0");
  assert.equal(decl(base, "width"), "36px");
  assert.match(states, /\.wf-toggle:is\(:active[^{]*\):not\(:disabled\) \{[^}]*background-color: var\(--wf-press-bg\)/);
  assert.match(states, /\.wf-toggle:checked:is\(:active[^{]*\):not\(:disabled\) \{[^}]*background-color: color-mix\(in srgb, var\(--text\) 25%, var\(--accent\)\)/);
});

test("rows and folds have one look", () => {
  assert.match(states, /\.wf-row\[aria-current="true"\] \{[^}]*background-color: var\(--accent-soft\)/);
  assert.match(states, /\.wf-fold svg \{[^}]*rotate: -90deg/);
  assert.match(states, /\.wf-fold\[aria-expanded="true"\] svg \{[^}]*rotate: 0deg/);
  assert.match(states, /\.wf-fold-count \{[^}]*margin-left: auto/);
});

test("CRT's Normal button, back box and filter are cream with the ink shadow, not orange", () => {
  for (const f of ["brutal.css", "record.css"]) {
    const css = read(f);
    for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/btn|custom-select-button/.test(sel)) assert.doesNotMatch(body, /#f29731/, `${f}: ${sel.trim().slice(0, 100)}`);
    }
    assert.doesNotMatch(css, /--sh-btn-2|--btn-2\b/, f);
  }
  assert.doesNotMatch(read("../themes/crt.css"), /--sh-btn-2|--btn-2\b/, "the orange tokens are gone");
});

test("a primary icon (the header's +) moves like the +▾ beside it: accent fill, rest shadow, lift and press", () => {
  const rest = block(states, /^:root:root \.wf-btn\.wf-icon\.wf-primary$/);
  assert.equal(decl(rest, "--wf-bg"), "var(--accent)");
  assert.equal(decl(rest, "box-shadow"), "var(--wf-sh-rest)", "raised at rest, it has nowhere to lift to");
  const hover = block(states, /^:root:root \.wf-btn\.wf-icon\.wf-primary:is\(:hover/);
  assert.equal(decl(hover, "--wf-bg"), "var(--accent)", "the ghost hover swaps the accent for a grey");
  const press = block(states, /^:root:root \.wf-btn\.wf-icon\.wf-primary:is\(:active/);
  assert.equal(decl(press, "--wf-bg"), "var(--accent)", "the ghost press swaps the accent for a grey");
  const rules = read("rules.css");
  for (const [, sel = "", body = ""] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/\.wf-icon\.wf-primary(?![^,]*:has)/.test(sel)) assert.doesNotMatch(body, /box-shadow|--wf-bg/, `rules.css restyles the + : ${sel.trim()}`);
  }
});

// !important so no later rule (a 24px pill, a 40px filter row) can undercut
// it: WCAG 2.5.5 and Apple HIG ask 44pt, Material 48dp.
test("a finger gets 44px on every button size and on tools, and a busy sm button still spins", () => {
  const buttons = read("buttons.css");
  const coarse = buttons.match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  const height = [...coarse.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, , b = ""]) => decl(b, "min-height") === "var(--touch-min) !important");
  const width = [...coarse.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, , b = ""]) => decl(b, "min-width") === "var(--touch-min) !important");
  for (const sel of [".wf-btn", ".wf-btn.wf-sm", ".wf-tool"]) {
    assert.ok(height?.[1]?.split(",").some((s) => s.trim().endsWith(sel) && !s.trim().endsWith(`${sel}.wf-sm`)), `min-height misses ${sel}`);
  }
  for (const sel of [".wf-btn.wf-icon", ".wf-tool"]) assert.ok(width?.[1]?.split(",").some((s) => s.trim().endsWith(sel)), `min-width misses ${sel}`);
  for (const rule of [height, width]) assert.ok(rule?.[1]?.split(",").every((s) => s.trim().startsWith(":root:not([data-desktop]) ")), "the desktop app keeps desktop sizes");
  assert.match(states, /\.wf-btn\[aria-busy="true"\]::after \{/);
  assert.doesNotMatch(states, /\.wf-btn(?::not\([^)]*\))?:not\(\.wf-sm\)\[aria-busy/, "the spinner skips sm buttons");
});

test("button size and padding come from the size tokens, and icons are square", () => {
  assert.equal(decl(block(states, /^:root:root \.wf-btn$/), "padding"), "var(--control-pad)");
  assert.equal(decl(block(states, /^:root:root \.wf-btn\.wf-sm$/), "padding"), "var(--control-pad-sm)");
  const icon = block(states, /^:root:root \.wf-btn\.wf-icon$/);
  assert.equal(decl(icon, "width"), "var(--wf-h)");
  assert.equal(decl(icon, "height"), "var(--wf-h)");
  assert.equal(decl(icon, "padding"), "0");
  const iconSm = block(states, /^:root:root \.wf-btn\.wf-icon\.wf-sm$/);
  assert.equal(decl(iconSm, "width"), "var(--wf-h-sm)");
  assert.equal(decl(iconSm, "padding"), "0");
  const base = read("base.css");
  assert.match(base, /--control-pad-sm:\s*5px 10px/);
  assert.match(base, /--control-pad:\s*7px 13px/);
});

test("danger is a tone: red fill on raised buttons, red ink on ghost and icon", () => {
  const primary = block(states, /^:root:root \.wf-btn\.wf-primary\.wf-danger$/);
  assert.equal(decl(primary, "--wf-bg"), "var(--wf-danger-fill)");
  assert.equal(decl(primary, "--wf-fg"), "var(--wf-danger-fg)");
  assert.equal(decl(primary, "--wf-bd"), "var(--wf-danger-fill)");
  assert.equal(decl(block(states, /^:root:root \.wf-btn\.wf-danger$/), "--wf-fg"), "var(--wf-danger)");
  const hover = block(states, /^:root:root \.wf-btn\.wf-danger:is\(\.wf-ghost, \.wf-icon\):not\(\.wf-primary\):is\(:hover/);
  assert.equal(decl(hover, "--wf-bg"), "var(--wf-danger-soft)");
  assert.equal(decl(hover, "--wf-bd"), "var(--wf-danger)");
  assert.match(states, /--wf-danger-fg: var\(--danger-fg, var\(--accent-fg\)\)/);
  assert.doesNotMatch(states, /wf-danger-ghost/);
});

test("CRT's big pixel face does not make its buttons taller than the size tokens", () => {
  const crt = block(states, /^:root:root\[data-theme="crt"\] \.wf-btn:not\(\.wf-icon\)$/);
  assert.equal(decl(crt, "padding-block"), "0");
  assert.equal(decl(crt, "line-height"), "1");
});
