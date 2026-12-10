import assert from "node:assert/strict";
import test from "node:test";
import type { FeatureModule } from "@weaveforge/core";
import {
  LOCKED_MODULE_IDS,
  goesOffWith,
  moduleSwitchRows,
  parseModulePrefs,
  switchModule,
  switchedOnModules,
} from "../lib/module-switches";

const mod = (id: string, requires?: string[]): FeatureModule => ({ id, title: id, navItems: [], routes: [], requires });
const ids = (mods: readonly FeatureModule[]) => mods.map((m) => m.id);

test("every module is on when nothing is switched off", () => {
  const mods = [mod("papers"), mod("plan")];
  assert.deepEqual(ids(switchedOnModules(mods, { disabled: [] })), ["papers", "plan"]);
});

test("a switched-off module is left out", () => {
  const mods = [mod("papers"), mod("plan")];
  assert.deepEqual(ids(switchedOnModules(mods, { disabled: ["plan"] })), ["papers"]);
});

test("Home, Workspace and Settings cannot be switched off", () => {
  const mods = [...LOCKED_MODULE_IDS].map((id) => mod(id));
  assert.deepEqual(ids(switchedOnModules(mods, { disabled: [...LOCKED_MODULE_IDS] })), [...LOCKED_MODULE_IDS]);
});

test("a module whose requirement is off is off too, through a chain", () => {
  const mods = [mod("vault"), mod("wiki", ["vault"]), mod("graph", ["wiki"])];
  assert.deepEqual(ids(switchedOnModules(mods, { disabled: ["vault"] })), []);
});

test("a module whose requirement is missing from the build is off", () => {
  assert.deepEqual(ids(switchedOnModules([mod("wiki", ["vault"])], { disabled: [] })), []);
});

test("a requirement cycle does not hang and turns both off", () => {
  const mods = [mod("a", ["b"]), mod("b", ["a"]), mod("c")];
  assert.deepEqual(ids(switchedOnModules(mods, { disabled: [] })), ["c"]);
});

test("prefs read from settings.json tolerate junk", () => {
  assert.deepEqual(parseModulePrefs(undefined), { disabled: [] });
  assert.deepEqual(parseModulePrefs("x"), { disabled: [] });
  assert.deepEqual(parseModulePrefs({ disabled: "plan" }), { disabled: [] });
  assert.deepEqual(parseModulePrefs({ disabled: ["plan", 3, null] }), { disabled: ["plan"] });
});

test("switch rows: locked, on, and off because a requirement is off", () => {
  const mods = [mod("dashboard"), mod("vault"), mod("wiki", ["vault"]), mod("plan")];
  const rows = moduleSwitchRows(mods, { disabled: ["vault", "plan"] });
  assert.deepEqual(
    rows.map((r) => [r.id, r.on, r.locked, r.blockedBy]),
    [
      ["dashboard", true, true, []],
      ["vault", false, false, []],
      ["wiki", false, false, ["vault"]],
      ["plan", false, false, []],
    ],
  );
});

test("switching off adds the id once; switching on removes it", () => {
  assert.deepEqual(switchModule({ disabled: ["plan"] }, "plan", false), { disabled: ["plan"] });
  assert.deepEqual(switchModule({ disabled: [] }, "plan", false), { disabled: ["plan"] });
  assert.deepEqual(switchModule({ disabled: ["plan", "wiki"] }, "plan", true), { disabled: ["wiki"] });
});

test("a locked module cannot be switched off", () => {
  assert.deepEqual(switchModule({ disabled: [] }, "dashboard", false), { disabled: [] });
});

test("goesOffWith lists the modules that switch off along with one, through a chain", () => {
  const mods = [mod("vault"), mod("wiki", ["vault"]), mod("graph", ["wiki"]), mod("plan")];
  assert.deepEqual(ids(goesOffWith(mods, { disabled: [] }, "vault")), ["wiki", "graph"]);
  assert.deepEqual(ids(goesOffWith(mods, { disabled: ["graph"] }, "vault")), ["wiki"]);
  assert.deepEqual(ids(goesOffWith(mods, { disabled: [] }, "plan")), []);
});
