/**
 * Settings → Modules: one switch per module. Home, Workspace and Settings show
 * as on and cannot be switched; a module kept off by one it needs says which.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeatureModule } from "@weaveforge/core";

import { ModuleSwitchList } from "../ui/modules-panel";

const mod = (id: string, requires?: string[]): FeatureModule => ({ id, title: id.toUpperCase(), navItems: [], routes: [], requires });
const mods = [mod("dashboard"), mod("vault"), mod("wiki", ["vault"]), mod("plan")];

function render(disabled: string[]) {
  return renderToStaticMarkup(createElement(ModuleSwitchList, { mods, prefs: { disabled }, onChange: () => {} }));
}

test("the panel is the modules tab's tabpanel", () => {
  assert.match(render([]), /role="tabpanel" aria-labelledby="settings-tab-modules"/);
});

test("every module has a switch, checked when on", () => {
  const html = render(["plan"]);
  for (const title of ["DASHBOARD", "VAULT", "WIKI", "PLAN"]) assert.match(html, new RegExp(title));
  assert.match(html, /aria-label="VAULT" checked=""/);
  assert.match(html, /aria-label="PLAN"\/>/);
});

test("a locked module's switch is on and disabled", () => {
  const input = render([]).match(/<input[^>]*aria-label="DASHBOARD"[^>]*\/>/)?.[0] ?? "";
  assert.match(input, /checked=""/);
  assert.match(input, /disabled=""/);
});

test("a module kept off by a requirement keeps its own switch and names what it needs", () => {
  const html = render(["vault"]);
  assert.match(html, /aria-label="WIKI" checked=""/);
  assert.match(html, /Needs VAULT/);
});

test("the presets are buttons, the one the switches match pressed", () => {
  const withLab = [...mods, mod("experiments")];
  const html = (disabled: string[]) =>
    renderToStaticMarkup(createElement(ModuleSwitchList, { mods: withLab, prefs: { disabled }, onChange: () => {} }));
  for (const label of ["Reader", "Thesis", "Lab"]) assert.match(html([]), new RegExp(`aria-pressed="(true|false)"[^>]*>${label}<`));
  assert.match(html([]), /aria-pressed="true"[^>]*>Lab</);
  assert.match(html(["experiments"]), /aria-pressed="true"[^>]*>Thesis</);
  assert.match(html(["plan"]), /aria-pressed="false"[^>]*>Lab</);
});
