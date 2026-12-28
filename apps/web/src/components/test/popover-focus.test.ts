import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { focusFirstControl, focusFirstField } from "../modal";
import { restoreFocus } from "../popover";

(globalThis as { document?: unknown }).document ??= { activeElement: null };

/** A panel with one button and no fields; records what got focus. */
function panel() {
  const focused: string[] = [];
  const button = { focus: () => focused.push("button") };
  const root = {
    contains: () => false,
    querySelector: (sel: string) => (sel.includes("button") ? button : null),
    focus: () => focused.push("panel"),
  };
  return { root: root as unknown as HTMLElement, focused };
}

test("a click-opened menu focuses the panel, so no row wears the keyboard ring", () => {
  const { root, focused } = panel();
  focusFirstField(root, { buttons: false });
  assert.deepEqual(focused, ["panel"]);
});

test("a key-opened menu focuses its first row", () => {
  const { root, focused } = panel();
  focusFirstField(root);
  assert.deepEqual(focused, ["button"]);
});

test("an arrow from the panel enters the first row", () => {
  const { root, focused } = panel();
  focusFirstControl(root);
  assert.deepEqual(focused, ["button"]);
});

test("a menu row marked danger is painted in the danger colour", () => {
  const css = readFileSync(fileURLToPath(new URL("../../app/styles/states.css", import.meta.url)), "utf8");
  assert.match(css, /^:root:root \.wf-item\.wf-danger \{ color: var\(--wf-danger\); \}$/m);
});

test("drop-down triggers share the button motion, and the select menu has no second open animation", () => {
  const styles = (f: string) => readFileSync(fileURLToPath(new URL(`../../app/styles/${f}`, import.meta.url)), "utf8");
  const states = styles("states.css");
  assert.match(states, /\.wf-select:hover:not\(:disabled\) \{ translate: var\(--wf-lift-x\) var\(--wf-lift\)/);
  assert.match(states, /\.wf-select:is\(:active, \[aria-expanded="true"\]\):not\(:disabled\), [^{]*\.wf-btn\[aria-expanded="true"\] \{ translate: var\(--wf-press\) var\(--wf-press\); box-shadow: var\(--wf-sh-flat\);/);
  assert.doesNotMatch(styles("forms.css"), /animation: menu-in/);
  assert.doesNotMatch(styles("brutal.css"), /\.custom-select-button/);
});

test("a segmented control is separate chips, with no second frame drawn around them", () => {
  const styles = (f: string) => readFileSync(fileURLToPath(new URL(`../../app/styles/${f}`, import.meta.url)), "utf8");
  assert.doesNotMatch(styles("brutal.css"), /\.(wf-)?seg \{/);
  assert.match(styles("states.css"), /^:root:root \.wf-seg \{\n  display: inline-flex; gap: 2px; padding: 3px;/m);
});

test("the title-bar menu drops from its button at every width and is fitted to the window", () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
  const sheet = read("../../app/styles/overlays.css").split("\n").find((l) => l.includes("top: auto !important") || /:is\(\.popover-panel/.test(l));
  assert.match(sheet ?? "", /\.popover-panel:not\(\.title-bar-menu\)/);
  const titleBarCss = read("../../app/styles/title-bar.css");
  assert.doesNotMatch(titleBarCss, /\.title-bar-menus\s*\{[^}]*overflow(?:-[xy])?:\s*(?:hidden|clip)/);
  const bar = read("../desktop-title-bar.tsx");
  assert.match(bar, /panel\.style\.left = /);
  assert.match(bar, /panel\.style\.maxHeight = /);
});

test("icon popover triggers in .screen-actions keep their standard square .wf-icon width", () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
  const rulesCss = read("../../app/styles/rules.css");
  const dashboardCss = read("../../app/styles/dashboard.css");
  assert.doesNotMatch(rulesCss, /\.screen-actions\s*>\s*\.popover:has\(>\s*\.wf-icon\)\s*>\s*button\s*\{[^}]*width:\s*auto/);
  assert.match(dashboardCss, /\.screen-actions\s*>\s*\.popover:not\(:has\(>\s*\.wf-icon\)\)\s*>\s*button\s*\{\s*width:\s*100%;\s*\}/);
});

test("checkbox checkmarks are centered and forms.css has no legacy tick collision", () => {
  const styles = (f: string) => readFileSync(fileURLToPath(new URL(`../../app/styles/${f}`, import.meta.url)), "utf8");
  const forms = styles("forms.css");
  const states = styles("states.css");

  // forms.css must not define a legacy unicode tick or inset: 0 on checkboxes that breaks positioning
  assert.doesNotMatch(forms, /input\[type="checkbox"\]\.themed-check/);
  assert.doesNotMatch(forms, /\.themed-check:checked::after/);

  // states.css centers the checkmark using translate and position
  assert.match(states, /\.wf-check:not\(\[role="switch"\], \.wf-toggle\)::after\s*\{[^}]*left:\s*50%;\s*top:\s*45%;[^}]*translate:\s*-50%\s*-50%;/);
  assert.match(states, /\.wf-check:not\(\[role="switch"\], \.wf-toggle\):is\(:checked, :indeterminate\)\s*\{[^}]*border-color:\s*var\(--accent\);/);
});

test("closing a menu returns focus to its trigger only when focus was lost or left in the panel", () => {
  const doc = globalThis as unknown as { document: { activeElement: unknown; body: unknown } };
  const body = {};
  const inPanel = {};
  const panelEl = { contains: (n: unknown) => n === inPanel } as unknown as HTMLElement;
  let restored = 0;
  const trigger = { focus: () => { restored += 1; } } as unknown as HTMLElement;
  const at = (el: unknown) => { doc.document = { activeElement: el, body }; };

  at(body); restoreFocus(trigger, panelEl);
  at(null); restoreFocus(trigger, null);
  at(inPanel); restoreFocus(trigger, panelEl);
  assert.equal(restored, 3);

  // A row that opened a rename field moved focus on purpose; closing must not steal it.
  at({ tagName: "INPUT" }); restoreFocus(trigger, panelEl);
  assert.equal(restored, 3);
});
