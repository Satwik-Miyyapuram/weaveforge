/**
 * A combined view: one nav entry, its modules as tabs, the picked one shown.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeatureModule } from "@weaveforge/core";

import { CombinedViewBody } from "../combined-view-screen";
import { PageHeaderTitleSlot } from "../screen-head";

const mod = (id: string, title: string): FeatureModule => ({ id, title, navItems: [], routes: [] });
const modules = [mod("papers", "Papers"), mod("vault", "Notes")];
const view = { id: "library", label: "Library", modules: ["vault", "papers", "plan"] };

function Screen() {
  const titleSlot = useContext(PageHeaderTitleSlot);
  return createElement("div", null, titleSlot, createElement("p", null, "SCREEN"));
}

function render(props: Partial<Parameters<typeof CombinedViewBody>[0]>) {
  return renderToStaticMarkup(
    createElement(CombinedViewBody, { view, modules, active: "papers", onPick: () => {}, ...props }, createElement(Screen)),
  );
}

test("the view's modules that are on are tabs, in the view's order", () => {
  const html = render({});
  assert.match(html, /role="tablist" aria-label="Library"/);
  assert.ok(html.indexOf("Notes") < html.indexOf("Papers"));
  assert.doesNotMatch(html, /plan/i);
});

test("the picked module's tab is selected and its screen shows", () => {
  const html = render({});
  assert.match(html, /aria-selected="true"[^>]*>(<[^>]+>)*Papers/);
  assert.match(html, /SCREEN/);
});

test("an unknown view says so and shows no screen", () => {
  const html = render({ view: undefined });
  assert.match(html, /This view is gone/);
  assert.doesNotMatch(html, /SCREEN/);
});

test("a view with none of its modules on says so", () => {
  const html = render({ modules: [] });
  assert.match(html, /None of this view&#x27;s modules are on/);
  assert.doesNotMatch(html, /SCREEN/);
});
