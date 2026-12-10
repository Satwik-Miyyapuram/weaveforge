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
const phone = (css: string) => css.slice(css.indexOf("@media (max-width: 599px)"));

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
  const before = rules.slice(0, rules.indexOf("@media (max-width: 599px)"));
  assert.match(before, /\.screen-title-phone \{ display: none; \}/);
  assert.match(phone(rules), /\.screen-title-desk \{ display: none; \}/);
  assert.match(phone(rules), /\.screen-title-phone \{ display: inline; \}/);
});

test("Home titles itself Home on a phone", () => {
  assert.match(src("features/dashboard/ui/dashboard-screen.tsx"), /phoneTitle="Home"/);
});

test("on a phone only Quick add's + floats", () => {
  assert.match(phone(src("app/styles/rules.css")), /\.home-quick-add > \.popover \{ display: none; \}/);
});

test("on a phone Home's actions take only their width, so the title fits", () => {
  assert.match(phone(src("app/styles/rules.css")), /\.dashboard-screen \.screen-actions \{ width: auto; \}/);
});
