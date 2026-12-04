/**
 * The app's field styles (12px padding, 36px height, theme borders) stop at
 * Overleaf's IDE: its 32px page-number box was left 3px for the digit. The
 * guard is `:where()`, so it adds no specificity to the app's rules.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (file: string) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
const GUARD = ":where(:not(.ol-ide *))";
const FIELD = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])';

test("base field rules skip the Overleaf IDE", () => {
  const css = read("forms.css");
  assert.match(css, /^input:where\(:not\(\.ol-ide \*\)\),\ntextarea:where\(:not\(\.ol-ide \*\)\) \{/m);
  assert.equal(css.split(`${FIELD}${GUARD}`).length - 1, 2);
});

test("themed field rules skip the Overleaf IDE", () => {
  const css = read("brutal.css");
  for (const head of [
    ':root:is([data-theme="brutal"], [data-theme="brutal-dark"], [data-theme="crt"]) :is(',
    ':root[data-theme="crt"] :is(',
  ]) {
    let at = css.indexOf(head);
    assert.notEqual(at, -1);
    for (; at !== -1; at = css.indexOf(head, at + 1)) {
      const brace = css.indexOf("{", at);
      if (!css.slice(at, brace).includes("input:not(")) continue;
      assert.ok(css.slice(at, brace).trimEnd().endsWith(GUARD), css.slice(at, brace));
    }
  }
});
