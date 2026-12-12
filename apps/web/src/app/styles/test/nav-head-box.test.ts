/** The sidebar's brand button is a stamped box that moves like a button, open or folded into the rail. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../nav.css", import.meta.url)), "utf8");

test("the brand button wears the card's edge and radius, with a button's small rest shadow", () => {
  const rule = css.match(/:root:root \.nav-head > \.wf-nav \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /border: var\(--wf-bw\) solid var\(--wf-line\)/);
  assert.match(rule, /border-radius: var\(--wf-rcard\)/);
  assert.match(rule, /box-shadow: var\(--wf-sh-rest\)/, "the card shadow is too heavy on a button");
  assert.match(rule, /background: var\(--card-tint, var\(--surface\)\)/);
});

test("the folded rail keeps the box: nothing there strips its border or shadow", () => {
  const folded = [...css.matchAll(/\.nav-collapsed \.nav-head[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
  assert.doesNotMatch(folded, /box-shadow: none|border: (0|none)/);
});

test("hover lifts the brand button onto a grown shadow; press sinks it into the shadow", () => {
  const hover = css.match(/:root:root \.nav-head > \.wf-nav:is\(:hover[^{]*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(hover, /translate: var\(--wf-lift-x\) var\(--wf-lift\)/);
  assert.match(hover, /box-shadow: var\(--wf-sh-up\)/);
  const press = css.match(/:root:root \.nav-head > \.wf-nav:is\(:active[^{]*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(press, /translate: var\(--wf-press\) var\(--wf-press\)/);
  assert.match(press, /box-shadow: var\(--wf-sh-flat\)/);
  const rule = css.match(/:root:root \.nav-head > \.wf-nav \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /transition:[^;]*translate[^;]*box-shadow/, "the move is animated");
});
