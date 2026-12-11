/** On a phone only the header's + or +▾ floats; a primary with words stays in the header, unclipped. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../rules.css", import.meta.url)), "utf8");

test("the floating button rule targets only the icon + and the +▾ split", () => {
  const fab = [...css.matchAll(/([^{}]*\.screen-actions[^{}]*)\{[^}]*position: fixed/g)].map((m) => m[1]!.trim());
  assert.ok(fab.length > 0, "a floating rule exists");
  for (const sel of fab) assert.match(sel, /\.wf-primary:is\(\.wf-icon, :has\(> \.add-split-rule\)\)/, sel);
});

test("the wrapper of a floating + takes no room in the header row (mock B: ⋯ sits at the right edge)", () => {
  // dashboard.css gives a phone `.screen-actions > .popover` flex: 1 1 0; once its + floats the
  // empty wrapper still split the row with the title, wrapping the count chips. :has() cannot nest.
  assert.match(css, /:root:root \.screen-actions > \.popover:is\(:has\(> \.wf-primary\.wf-icon\), :has\(> \.wf-primary > \.add-split-rule\)\) \{ flex: 0 0 0; \}/);
});
