/** 0.9.13: the palette's own actions are commands in the registry, like a mod's. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { builtinCommands } from "../lib/builtin-commands";
import { paletteCommands } from "../lib/contributions";

const calls: string[] = [];
const deps = (dark: boolean) => ({
  dark,
  shortcutsHint: "Ctrl+/",
  newProject: () => calls.push("new"),
  toggleTheme: () => calls.push("theme"),
  showShortcuts: () => calls.push("keys"),
});

test("the built-in commands are New project, the theme switch and Keyboard shortcuts", () => {
  assert.deepEqual(
    builtinCommands(deps(false)).map((c) => [c.id, c.label]),
    [
      ["builtin.new-project", "New project"],
      ["builtin.theme", "Switch to dark theme"],
      ["builtin.shortcuts", "Keyboard shortcuts"],
    ],
  );
  assert.equal(builtinCommands(deps(true))[1]?.label, "Switch to light theme");
});

test("each built-in command runs its action", () => {
  calls.length = 0;
  for (const c of builtinCommands(deps(false))) c.run();
  assert.deepEqual(calls, ["new", "theme", "keys"]);
});

test("a hint shows in the palette without binding a key", () => {
  const keys = builtinCommands(deps(false)).find((c) => c.id === "builtin.shortcuts");
  assert.equal(keys?.shortcut, undefined);
  assert.equal(paletteCommands(keys ? [keys] : [])[0]?.shortcut, "Ctrl+/");
});

test("the palette no longer hard-codes the built-in commands", () => {
  const src = readFileSync(new URL("../components/jump-to-palette.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /label: "New project"/);
  assert.doesNotMatch(src, /Switch to dark theme/);
});
