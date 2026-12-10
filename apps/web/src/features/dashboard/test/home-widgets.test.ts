/** 0.9.12 Home: one ordered list of widgets, each on or off, kept in settings.json. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_WIDGETS, moveHomeWidget, resolveHomeWidgets, toggleHomeWidget } from "../application/home-widgets";

const ids = (list: { id: string }[]) => list.map((w) => w.id);
const on = (list: { id: string; on: boolean }[]) => list.filter((w) => w.on).map((w) => w.id);

test("nothing saved gives the default order with the mock's six widgets on", () => {
  const list = resolveHomeWidgets(undefined, false);
  assert.deepEqual(ids(list), HOME_WIDGETS.filter((w) => w.id !== "team").map((w) => w.id));
  assert.deepEqual(on(list), ["continue", "focus", "attention", "progress", "pinned", "recent-log"]);
});

test("a supervisor also gets the team widget, on, after attention", () => {
  const list = resolveHomeWidgets(undefined, true);
  assert.deepEqual(on(list), ["continue", "focus", "attention", "team", "progress", "pinned", "recent-log"]);
  assert.deepEqual(ids(resolveHomeWidgets(undefined, false)).includes("team"), false);
});

test("a saved list keeps its order and switches; unknown ids drop, new widgets append in default state", () => {
  const saved = [
    { id: "recent-log", on: true },
    { id: "gone-widget", on: true },
    { id: "continue", on: false },
    { id: "library", on: true },
  ];
  const list = resolveHomeWidgets(saved, false);
  assert.deepEqual(ids(list).slice(0, 3), ["recent-log", "continue", "library"]);
  assert.deepEqual(on(list).slice(0, 2), ["recent-log", "library"]);
  assert.equal(list.find((w) => w.id === "focus")?.on, true);
  assert.equal(new Set(ids(list)).size, list.length);
});

test("junk in the settings file reads as the default, never a crash", () => {
  for (const junk of [null, 3, "x", [1, null, { id: 4 }], { id: "continue" }, [{ id: "continue", on: "yes" }]]) {
    const list = resolveHomeWidgets(junk, false);
    assert.equal(list.length, HOME_WIDGETS.length - 1);
  }
  assert.equal(resolveHomeWidgets([{ id: "continue", on: "yes" }], false)[0]!.on, true);
});

test("a duplicated id keeps its first place", () => {
  const list = resolveHomeWidgets([{ id: "focus", on: false }, { id: "focus", on: true }], false);
  assert.equal(list.filter((w) => w.id === "focus").length, 1);
  assert.equal(list[0]!.on, false);
});

test("move and toggle return a new list and leave the input alone", () => {
  const list = resolveHomeWidgets(undefined, false);
  const moved = moveHomeWidget(list, 0, 2);
  assert.deepEqual(ids(moved).slice(0, 3), ["focus", "attention", "continue"]);
  assert.equal(list[0]!.id, "continue");
  assert.deepEqual(moveHomeWidget(list, 0, 99), list);
  const toggled = toggleHomeWidget(list, "library");
  assert.equal(toggled.find((w) => w.id === "library")?.on, true);
  assert.equal(list.find((w) => w.id === "library")?.on, false);
});
