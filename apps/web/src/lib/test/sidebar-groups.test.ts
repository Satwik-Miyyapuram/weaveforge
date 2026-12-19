/** The sidebar's sections (mock B): Supervision is work, so it sits under Work, not Inbox. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { modNavPath, phoneGroups, sidebarGroups } from "../sidebar-groups";

const work = { key: "work", label: "Work", icon: "flask", items: [{ key: "plan", label: "Plan", path: "/plan", icon: "plan" }] };
const link = (key: string) => ({ key, label: key, path: `/${key}`, icon: "x" });

test("Supervision leaves Inbox for the end of Work", () => {
  const groups = sidebarGroups([work], [link("ai-review"), link("shared"), link("supervision")]);
  assert.deepEqual(groups.map((g) => g.key), ["work", "inbox"]);
  assert.deepEqual(groups[0]!.items.map((i) => i.key), ["plan", "supervision"]);
  assert.deepEqual(groups[1]!.items.map((i) => i.key), ["ai-review", "shared"]);
});

test("no supervisees: Work as it was, Inbox last", () => {
  const groups = sidebarGroups([work], [link("ai-review")]);
  assert.deepEqual(groups[0]!.items.map((i) => i.key), ["plan"]);
  assert.equal(groups[1]!.label, "Inbox");
});

test("no Work group keeps Supervision in Inbox; an empty Inbox is no section", () => {
  assert.deepEqual(sidebarGroups([], [link("supervision")])[0]!.items.map((i) => i.key), ["supervision"]);
  assert.deepEqual(sidebarGroups([work], []).map((g) => g.key), ["work"]);
});

test("mod pages get their own Mods group after Inbox, linking to /mods?id=", () => {
  const groups = sidebarGroups([work], [link("shared")], [{ id: "wc:main", label: "Word count" }]);
  assert.deepEqual(groups.map((g) => g.key), ["work", "inbox", "mods"]);
  const mods = groups[2]!;
  assert.equal(mods.label, "Mods");
  assert.deepEqual(mods.items, [{ key: "mod:wc:main", label: "Word count", path: "/mods?id=wc%3Amain", icon: "box" }]);
  assert.deepEqual(sidebarGroups([work], [], []).map((g) => g.key), ["work"]);
});

test("on /mods the sidebar marks the page shown, by page id or by its mod's id", () => {
  const pages = [{ id: "wc:main", label: "Word count" }, { id: "bc:main", label: "Bars" }];
  assert.equal(modNavPath("/mods", "bc:main", pages), "/mods?id=bc%3Amain");
  assert.equal(modNavPath("/mods/", "wc", pages), "/mods?id=wc%3Amain");
  assert.equal(modNavPath("/mods", "gone", pages), "/mods");
  assert.equal(modNavPath("/mods", null, pages), "/mods");
  assert.equal(modNavPath("/notes", "wc:main", pages), "/notes");
});

test("a phone's Work strip ends with Supervision too, and grows no Inbox strip", () => {
  const groups = phoneGroups([work], [link("ai-review"), link("supervision")]);
  assert.deepEqual(groups.map((g) => g.key), ["work"]);
  assert.deepEqual(groups[0]!.items.map((i) => i.key), ["plan", "supervision"]);
  assert.deepEqual(phoneGroups([work], []), [work]);
});
