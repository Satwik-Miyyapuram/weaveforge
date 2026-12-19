/**
 * Minimize, maximize and close are OS caption buttons: flat tiles that only
 * tint on hover. The theme hover lift (states.css) moves a quiet button and
 * stacks a hard shadow under it, which on the title bar drew a block; the
 * caption buttons cancel it in every state.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "title-bar.css"), "utf8");

test("caption buttons never lift or cast the theme's shadow", () => {
  const rule = css.match(/:root:root:root \.title-bar-window > \.wf-btn \{([^}]*)\}/)?.[1] ?? "";
  for (const decl of ["--u-x: 0px !important", "--u-y: 0px !important", "--u-d: 0px !important", "translate: none !important", "box-shadow: none !important"]) {
    assert.ok(rule.includes(decl), `missing ${decl}`);
  }
});
