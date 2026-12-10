import assert from "node:assert/strict";
import test from "node:test";

import { type ContextMenuContribution, contributedMenuItems, paletteCommands } from "../lib/contributions";

/** A stand-in for a DOM element: only `closest` is read. */
const elementMatching = (selectors: readonly string[]) =>
  ({ closest: (s: string) => (selectors.includes(s) ? {} : null) }) as unknown as Element;

const paperMenu: ContextMenuContribution = {
  id: "mod.cite",
  selector: ".paper-card",
  items: () => [{ id: "cite", label: "Copy citation" }],
};

test("a menu contribution adds its items under a separator when the target matches", () => {
  const items = contributedMenuItems(elementMatching([".paper-card"]), [paperMenu]);
  assert.deepEqual(
    items.map((i) => i.kind ?? i.id),
    ["separator", "cite"],
  );
});

test("a menu contribution adds nothing when the target does not match", () => {
  assert.deepEqual(contributedMenuItems(elementMatching([".note"]), [paperMenu]), []);
});

test("a target that is not an element gets no contributions", () => {
  assert.deepEqual(contributedMenuItems(null, [paperMenu]), []);
  assert.deepEqual(contributedMenuItems({} as EventTarget, [paperMenu]), []);
});

test("a contribution that throws is skipped, the others still show", () => {
  const broken: ContextMenuContribution = {
    id: "mod.broken",
    selector: ".paper-card",
    items: () => {
      throw new Error("boom");
    },
  };
  const items = contributedMenuItems(elementMatching([".paper-card"]), [broken, paperMenu]);
  assert.deepEqual(
    items.map((i) => i.kind ?? i.id),
    ["separator", "cite"],
  );
});

test("palette commands keep their order and get a command: key", () => {
  let ran = "";
  const rows = paletteCommands([
    { id: "a", label: "A", run: () => (ran = "a") },
    { id: "b", label: "B", run: () => (ran = "b") },
  ]);
  assert.deepEqual(
    rows.map((r) => r.key),
    ["command:a", "command:b"],
  );
  rows[1]!.run();
  assert.equal(ran, "b");
});

test("toolbar buttons are picked by toolbar, in order", async () => {
  const { toolbarButtons } = await import("../lib/contributions");
  const run = () => {};
  const rows = toolbarButtons("ink", [
    { id: "a", toolbar: "ink", label: "A", run },
    { id: "b", toolbar: "reader", label: "B", run },
    { id: "c", toolbar: "ink", label: "C", run },
  ]);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["a", "c"],
  );
});

test("side panels are picked by where they go", async () => {
  const { sidePanels } = await import("../lib/contributions");
  const render = () => null;
  const rows = sidePanels("reader", [
    { id: "a", where: "reader", label: "A", render },
    { id: "b", where: "notes", label: "B", render },
  ]);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["a"],
  );
});

test("a shortcut matches its keys and nothing else", async () => {
  const { matchesShortcut } = await import("../lib/contributions");
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods }) as KeyboardEvent;
  assert.equal(matchesShortcut(key("k", { ctrlKey: true, shiftKey: true }), "Mod+Shift+K"), true);
  assert.equal(matchesShortcut(key("K", { metaKey: true, shiftKey: true }), "Mod+Shift+K"), true);
  assert.equal(matchesShortcut(key("k", { ctrlKey: true }), "Mod+Shift+K"), false);
  assert.equal(matchesShortcut(key("k", { ctrlKey: true, shiftKey: true, altKey: true }), "Mod+Shift+K"), false);
  assert.equal(matchesShortcut(key("j", { ctrlKey: true, shiftKey: true }), "Mod+Shift+K"), false);
  assert.equal(matchesShortcut(key("F2"), "F2"), true);
  assert.equal(matchesShortcut(key("k", { ctrlKey: true, shiftKey: true }), ""), false);
});

test("a key runs the first command whose shortcut it matches", async () => {
  const { commandForKey } = await import("../lib/contributions");
  const event = { key: "y", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false } as KeyboardEvent;
  const run = () => {};
  const hit = commandForKey(event, [
    { id: "none", label: "None", run },
    { id: "x", label: "X", shortcut: "Mod+Shift+X", run },
    { id: "y", label: "Y", shortcut: "Mod+Shift+Y", run },
  ]);
  assert.equal(hit?.id, "y");
  assert.equal(commandForKey({ ...event, key: "q" } as KeyboardEvent, [{ id: "y", label: "Y", shortcut: "Mod+Shift+Y", run }]), undefined);
});

test("palette rows show a command's shortcut", () => {
  const rows = paletteCommands([{ id: "a", label: "A", shortcut: "Mod+Shift+A", run: () => {} }]);
  assert.equal(rows[0]!.shortcut, "Mod+Shift+A");
});

test("contributed themes become options with a mod: value and resolve back", async () => {
  const { themeOptions, contributedTheme } = await import("../lib/contributions");
  const config = { name: "Sea", mode: "dark" as const, surfaces: "borderless" as const, reactiveMotion: false, motionScale: 1, vars: { "--bg": "#012" } };
  const themes = [{ id: "sea", label: "Sea", config }];
  assert.deepEqual(themeOptions(themes), [{ value: "mod:sea", label: "Sea" }]);
  assert.equal(contributedTheme("mod:sea", themes), config);
  assert.equal(contributedTheme("dark", themes), undefined);
  assert.equal(contributedTheme("mod:gone", themes), undefined);
});
