/**
 * Settings → Modules → Combined views: list, one-click Library, a new view
 * from a name and two or more modules, remove.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeatureModule } from "@weaveforge/core";

import { CombinedViewsEditor } from "../ui/combined-views-editor";

const mod = (id: string, title: string): FeatureModule => ({ id, title, navItems: [], routes: [] });
const mods = [mod("dashboard", "Home"), mod("papers", "Papers"), mod("vault", "Notes"), mod("plan", "Plan")];

function render(views: { id: string; label: string; modules: string[] }[]) {
  return renderToStaticMarkup(createElement(CombinedViewsEditor, { mods, views, onChange: () => {} }));
}

test("each view is listed with its modules and a remove button", () => {
  const html = render([{ id: "w", label: "Work", modules: ["plan", "vault"] }]);
  assert.match(html, /Work/);
  assert.match(html, /Plan \+ Notes/);
  assert.match(html, /aria-label="Remove Work"/);
});

test("Library is one click until it is there", () => {
  assert.match(render([]), /Add Library \(Papers \+ Notes\)/);
  assert.doesNotMatch(render([{ id: "library", label: "Library", modules: ["papers", "vault"] }]), /Add Library/);
});

test("a new view picks from the switchable modules, and Add waits for a name and two", () => {
  const html = render([]);
  assert.match(html, /aria-label="View name"/);
  assert.match(html, /aria-label="Papers in the view"/);
  assert.doesNotMatch(html, /aria-label="Home in the view"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Add view</);
});
