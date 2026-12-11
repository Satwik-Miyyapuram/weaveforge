/** The sidebar's brand button is a stamped box like the cards, open or folded into the rail. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../nav.css", import.meta.url)), "utf8");

test("the brand button wears the card's edge, radius and shadow", () => {
  const rule = css.match(/:root:root \.nav-head > \.wf-nav \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /border: var\(--wf-bw\) solid var\(--wf-line\)/);
  assert.match(rule, /border-radius: var\(--wf-rcard\)/);
  assert.match(rule, /box-shadow: var\(--wf-sh-card\)/);
  assert.match(rule, /background: var\(--card-tint, var\(--surface\)\)/);
});

test("the folded rail keeps the box: nothing there strips its border or shadow", () => {
  const folded = [...css.matchAll(/\.nav-collapsed \.nav-head[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
  assert.doesNotMatch(folded, /box-shadow: none|border: (0|none)/);
});
