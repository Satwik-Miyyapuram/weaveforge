import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The header stays minimal: logo and name, Docs, GitHub and Open the app.
 *
 * A row of section links, a theme picker and four other controls made the top
 * of the page read as clutter. The theme picker lives in the footer instead.
 */

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../page.tsx");
const css = read("../scrolly.module.css");

const block = (tag: string) => {
  const found = page.match(new RegExp(`<${tag} className=\\{s[^}]*\\}>[\\s\\S]*?</${tag}>`))?.[0];
  assert.ok(found, `<${tag}> is missing`);
  return found;
};

test("the header holds only the brand, Docs, GitHub and Open the app", () => {
  const header = block("header");
  assert.doesNotMatch(header, /<nav/, "the header has a section nav again");
  assert.doesNotMatch(header, /ThemePicker/, "the theme picker is back in the header");
  assert.match(header, /<BrandMark \/><\/span>WeaveForge/);
  assert.match(header, /href=\{DOCS_URL\}>Docs</);
  assert.match(header, /href=\{REPO_URL\}/);
  assert.match(header, /href=\{APP_URL\}>Open the app</);
  assert.equal(header.match(/<a /g)?.length, 4, "the header has a link besides the four");
});

test("the theme picker sits in the footer", () => {
  assert.match(block("footer"), /<ThemePicker theme=\{theme\} onPick=\{pickTheme\} \/>/);
});

test("the footer's theme menu opens upward, since the footer is the bottom of the page", () => {
  const rule = css.match(/^\.foot \.picker-menu \{[^}]*\}/m)?.[0];
  assert.ok(rule, ".foot .picker-menu rule is missing");
  assert.match(rule, /top:\s*auto/);
  assert.match(rule, /bottom:\s*calc\(100% \+ 8px\)/);
});
