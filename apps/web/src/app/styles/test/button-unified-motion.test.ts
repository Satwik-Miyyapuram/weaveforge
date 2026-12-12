/**
 * Unified button motion: every button moves the same way and its shadow stays
 * glued to one spot. Raised buttons rest on their shadow and lift on hover;
 * flat buttons stay borderless until touched. Press travels along the hover's
 * axis, and hard themes draw their shadow as stacked 1px layers.
 *
 * These checks read states.css as text, so they fail until the unified section
 * is added there.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f: string) => readFileSync(path.join(app, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const states = read("styles/states.css");

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Every rule whose selector text equals `selector` after trim.
function rules(css: string, selector: string): string[] {
  const out: string[] = [];
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.trim() === selector) out.push(body);
  }
  return out;
}
const rule = (css: string, selector: string) => rules(css, selector)[0] ?? "";
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${esc(prop)}\\s*:\\s*([^;]+)`))?.[1]?.trim();

const ROOT_BRUTAL = `:root:root:is([data-theme="brutal"], [data-theme="brutal-dark"], [data-theme="crt"])`;
const EXTRUDE = `:root:root:root:is([data-theme="brutal"], [data-theme="brutal-dark"], [data-theme="crt"]) :is(:is(.wf-btn:not(.wf-ghost, .wf-icon), .wf-btn.wf-icon.wf-primary, :is(a, button).wf-chip, .wf-select), :is(.wf-btn:is(.wf-ghost, .wf-icon):not(.wf-primary), .wf-tool:not([aria-pressed="true"], [aria-checked="true"])))`;
const RAISED = `:root:root:root :is(.wf-btn:not(.wf-ghost, .wf-icon), .wf-btn.wf-icon.wf-primary, :is(a, button).wf-chip, .wf-select)`;
const RAISED_HOVER = `${RAISED}:is(:hover, [data-force~="hover"]):not(:disabled, [aria-disabled="true"], [aria-busy="true"])`;
const RAISED_PRESS = `${RAISED}:is(:active, [data-force~="press"], [aria-expanded="true"]):not(:disabled, [aria-disabled="true"], [aria-busy="true"])`;
const FLAT = `:root:root:root :is(.wf-btn:is(.wf-ghost, .wf-icon):not(.wf-primary), .wf-tool:not([aria-pressed="true"], [aria-checked="true"]))`;
const FLAT_REST = FLAT;
const FLAT_HOVER = `${FLAT}:is(:hover, [data-force~="hover"]):not(:disabled, [aria-disabled="true"], [aria-busy="true"])`;
const FLAT_PRESS = `${FLAT}:is(:active, [data-force~="press"], [aria-expanded="true"]):not(:disabled, [aria-disabled="true"], [aria-busy="true"])`;

test("@property registers --u-x, --u-y and --u-d as non-inheriting lengths", () => {
  for (const name of ["--u-x", "--u-y", "--u-d"]) {
    const body = states.match(new RegExp(`@property\\s+${esc(name)}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    assert.ok(body, `${name} is not registered`);
    assert.equal(decl(body, "syntax"), '"<length>"', `${name} syntax`);
    assert.equal(decl(body, "inherits"), "false", `${name} inherits`);
  }
});

test("soft themes press straight down (--u-px 0px); hard themes press diagonally (--u-px var(--wf-press))", () => {
  const root = rules(states, ":root").find((b) => b.includes("--u-px")) ?? "";
  assert.equal(decl(root, "--u-px"), "0px");
  const hard = rules(states, ROOT_BRUTAL).find((b) => b.includes("--u-ink")) ?? "";
  assert.equal(decl(hard, "--u-px"), "var(--wf-press)");
});

test("CRT eases with a plain cubic-bezier, not stepped", () => {
  const crt = rules(states, `:root:root[data-theme="crt"]`).find((b) => b.includes("--u-ease")) ?? "";
  const ease = decl(crt, "--u-ease") ?? "";
  assert.equal(ease, "cubic-bezier(.2, .7, .3, 1)");
  assert.ok(!ease.includes("steps("));
});

test("hard extrusion: six 1px layers that follow the depth, and up/press/flat all reuse them", () => {
  const body = rule(states, EXTRUDE);
  const rest = decl(body, "--u-rest") ?? "";
  const layers = rest.split(", min(");
  assert.equal(layers.length, 6, "six layers");
  const expected = (k: number) => `min(${k}px, round(var(--u-d), 1px)) min(${k}px, round(var(--u-d), 1px)) 0 var(--u-ink)`;
  layers.forEach((layer, i) => {
    const text = i === 0 ? layer : `min(${layer}`;
    assert.equal(text, expected(i + 1), `layer ${i + 1}`);
  });
  for (const prop of ["--u-up", "--u-press", "--u-flat"]) {
    assert.equal(decl(body, prop), "var(--u-rest)", prop);
  }
});

test("raised rest: translate follows the registered x/y and the border is the dark line", () => {
  const body = rule(states, RAISED);
  assert.equal(decl(body, "translate"), "round(var(--u-x), 1px) round(var(--u-y), 1px)");
  assert.equal(decl(body, "border-color"), "var(--wf-line)");
  assert.ok(decl(body, "transition")?.includes("--u-x var(--wf-t) var(--u-ease)"), "transition animates --u-x");
});

test("raised hover lifts; raised press sinks along the hover axis and stays down while its menu is open", () => {
  const hover = rule(states, RAISED_HOVER);
  assert.equal(decl(hover, "--u-x"), "var(--wf-lift-x)");
  assert.equal(decl(hover, "--u-y"), "var(--wf-lift)");

  const press = rule(states, RAISED_PRESS);
  assert.equal(decl(press, "--u-x"), "var(--u-px)");
  assert.equal(decl(press, "--u-y"), "var(--wf-press)");
  assert.ok(RAISED_PRESS.includes('[aria-expanded="true"]'), "press selector covers open menus");
});

test("flat buttons: borderless at rest, dark outline on hover and press, no move on press", () => {
  assert.equal(decl(rule(states, FLAT_REST), "border-color"), undefined, "no border at rest");

  assert.equal(decl(rule(states, FLAT_HOVER), "border-color"), "var(--wf-line)");

  const press = rule(states, FLAT_PRESS);
  assert.equal(decl(press, "border-color"), "var(--wf-line)");
  assert.equal(decl(press, "--u-x"), "0px");
  assert.equal(decl(press, "--u-y"), "0px");
});

test("the unified section comes after every button, chip and select rule so it wins ties", () => {
  const start = states.indexOf("@property --u-x");
  assert.ok(start >= 0, "unified section present");
  const lastSelect = states.lastIndexOf("wf-select:is(:active");
  const lastChip = states.lastIndexOf("wf-chip:is(:active");
  assert.ok(start > lastSelect, "after wf-select:is(:active rules");
  assert.ok(start > lastChip, "after wf-chip:is(:active rules");
});
