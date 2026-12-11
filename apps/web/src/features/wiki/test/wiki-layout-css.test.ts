/**
 * The wiki screen (mock B): Pages fills the left column at full height; Draft
 * and Health stack on the right. A phone stacks Pages over Health and opens
 * Draft from a button beside the search.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/entity-detail.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(at, css.indexOf("}", at));
};

test("pages spans both rows; draft over health on the right", () => {
  const layout = rule(".wiki-layout");
  assert.match(layout, /grid-template-areas:\s*"pages draft"\s*"pages health"/);
  assert.match(layout, /grid-template-rows:\s*auto 1fr/);
  assert.match(rule(".wiki-pages"), /grid-area:\s*pages;[^}]*align-self:\s*stretch/);
  assert.match(rule(".wiki-draft"), /grid-area:\s*draft/);
  assert.match(rule(".wiki-health"), /grid-area:\s*health/);
});

test("a tablet keeps two columns; only a phone stacks them, Draft behind its button", () => {
  assert.doesNotMatch(css, /@media \(max-width: 1000px\) \{ \.wiki-layout/);
  const m = /@media \(max-width: (\d+)px\) \{\s*\.wiki-layout \{([^}]*)\}([^@]*)/.exec(css);
  assert.ok(m, "a stacking breakpoint");
  assert.ok(Number(m[1]) < 768, `stacks at ${m[1]}px`);
  assert.match(m[2] ?? "", /grid-template-areas:\s*"draft"\s*"pages"\s*"health"/);
  assert.match(m[3] ?? "", /\.wiki-draft:not\(\.is-open\) \{ display: none; \}/);
  assert.match(m[3] ?? "", /\.wiki-draft-toggle \{ display: inline-flex; \}/);
  assert.match(css, /\n\.wiki-draft-toggle \{ display: none; \}/);
});
