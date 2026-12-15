/**
 * In borderless surfaces the desktop sidebar drops its hairline for a shadow.
 * On a dark theme that shadow is black on near-black and vanishes, leaving no
 * divider at all; dark themes add the hairline back inside the shadow.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("the borderless desktop sidebar draws the theme's nav line beside its shadow", () => {
  assert.match(read("../surfaces.css"), /border-right-color: transparent;\s*box-shadow: var\(--sh-nav\), var\(--nav-line, 0 0 transparent\);/);
});

test("dark themes set the nav line to a border-coloured hairline", () => {
  const common = read("../../themes/common.css");
  const dark = /\[data-theme="confetti-dark"\] \{([^}]*)\}/.exec(common)?.[1] ?? "";
  assert.match(dark, /--nav-line: inset -1px 0 0 var\(--border\);/);
});
