/**
 * Home on a phone (mock B): the header reads "Home", not the project name, and
 * Quick add's + is the one floating button; its ▾ stays in the header on
 * desktop only, so it does not cover the + with an empty square.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";

import { setContainerForTests } from "@/bootstrap";
import { ScreenHead } from "@/components/screen-head";

const src = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const phone = (css: string) => css.slice(css.indexOf("@media (max-width: 899px)"));

test("a phone title shows on phones and the title elsewhere", () => {
  setContainerForTests({ integrationConfig: { gitRead: [] } } as never);
  try {
    const html = renderToStaticMarkup(<ScreenHead title="msc-thesis" phoneTitle="Home" />);
    assert.match(html, /<span class="screen-title-desk">msc-thesis<\/span><span class="screen-title-phone">Home<\/span>/);
    assert.doesNotMatch(renderToStaticMarkup(<ScreenHead title="Notes" />), /screen-title-(desk|phone)/);
  } finally {
    setContainerForTests(null);
  }
});

test("rules.css swaps the two titles below 600px", () => {
  const rules = src("app/styles/rules.css");
  const before = rules.slice(0, rules.indexOf("@media (max-width: 899px)"));
  assert.match(before, /\.screen-title-phone \{ display: none; \}/);
  assert.match(phone(rules), /\.screen-title-desk \{ display: none; \}/);
  assert.match(phone(rules), /\.screen-title-phone \{ display: inline; \}/);
});

test("Home titles itself Home on a phone", () => {
  assert.match(src("features/dashboard/ui/dashboard-screen.tsx"), /phoneTitle="Home"/);
});

test("Quick add is the one +▾ button every page uses, so a phone floats it like theirs", () => {
  const bar = src("features/dashboard/ui/dashboard-edit-bar.tsx");
  assert.match(bar, /<AddMenu\s+label="Quick add"/);
  assert.doesNotMatch(bar, /home-quick-add|More ways to add/);
});

test("on a phone every head's actions take only their width, so the title fits", () => {
  assert.match(phone(src("app/styles/rules.css")), /:root:root \.screen-actions \{ width: auto; \}/);
});

test("on a phone, scrolling content pads past the floating + plus 16px", () => {
  assert.match(src("app/styles/nav.css"), /--fab-clear: calc\(var\(--nav-clear\) \+ var\(--s1\) \+ 56px \+ 16px\);/);
  assert.match(phone(src("app/styles/dashboard.css")), /\.app-shell \{\s*padding: 16px max\(16px, env\(safe-area-inset-right\)\) var\(--fab-clear\)/);
});
