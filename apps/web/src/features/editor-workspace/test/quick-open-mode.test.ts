import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  PALETTE_COMMANDS,
  filterItems,
  headingItems,
  quickOpenMode,
  tagItems,
} from "../application/quick-open-mode";

test("a leading #, @ or > picks tags, headings or commands; anything else is files", () => {
  assert.deepEqual(quickOpenMode(""), { mode: "files", term: "" });
  assert.deepEqual(quickOpenMode("report"), { mode: "files", term: "report" });
  assert.deepEqual(quickOpenMode("#vae"), { mode: "tags", term: "vae" });
  assert.deepEqual(quickOpenMode("@ Intro "), { mode: "headings", term: "Intro" });
  assert.deepEqual(quickOpenMode(">"), { mode: "commands", term: "" });
  // Only the first character switches: a # later in the query is a file search.
  assert.deepEqual(quickOpenMode("a#b"), { mode: "files", term: "a#b" });
});

test("filterItems keeps case-insensitive matches, prefix hits first, else in order", () => {
  const items = [
    { key: "1", label: "Split right", match: "Split right" },
    { key: "2", label: "Reopen closed tab", match: "Reopen closed tab" },
    { key: "3", label: "Close tab", match: "Close tab" },
  ];
  assert.deepEqual(filterItems(items, "").map((i) => i.key), ["1", "2", "3"]);
  assert.deepEqual(filterItems(items, "CLOSE").map((i) => i.key), ["3", "2"]);
  assert.deepEqual(filterItems(items, "zzz"), []);
});

test("tagItems lists one row per tag and note, sorted by tag, and matches on the tag", () => {
  const items = tagItems([
    { key: "n:a", title: "Alpha", tags: ["vae", "code"] },
    { key: "n:b", title: "Beta", tags: ["vae"] },
    { key: "n:c", title: "Gamma", tags: [] },
  ]);
  assert.deepEqual(
    items.map((i) => [i.label, i.detail, i.match, i.docKey]),
    [
      ["Alpha", "#code", "code", "n:a"],
      ["Alpha", "#vae", "vae", "n:a"],
      ["Beta", "#vae", "vae", "n:b"],
    ],
  );
  assert.deepEqual(filterItems(items, "va").map((i) => i.label), ["Alpha", "Beta"]);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length);
});

test("headingItems keeps the outline order and the node for the jump", () => {
  const nodes = [
    { key: "outline:0:intro", label: "Intro", path: "intro" },
    { key: "outline:1:method", label: "Method", path: "method" },
  ];
  const items = headingItems(nodes);
  assert.deepEqual(items.map((i) => [i.key, i.label, i.match]), [
    ["outline:0:intro", "Intro", "Intro"],
    ["outline:1:method", "Method", "Method"],
  ]);
  assert.equal(items[1]?.node, nodes[1]);
});

test("the command list leaves out chords other screens own and the palette itself", () => {
  const commands = PALETTE_COMMANDS.map((c) => c.command);
  for (const owned of ["quick-open", "command-palette", "workspace-search", "toggle-sidebar"]) {
    assert.ok(!commands.includes(owned as never), owned);
  }
  assert.ok(commands.includes("new-note"));
  assert.ok(commands.includes("split-right"));
  assert.equal(new Set(commands).size, commands.length);
  assert.ok(PALETTE_COMMANDS.every((c) => c.label.trim().length > 0));
});

test("the dialog reads the prefix and the screen hands it tags, headings and commands", () => {
  const dialog = readFileSync(new URL("../ui/quick-open-dialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /quickOpenMode\(/);
  // The palette's item builders moved out of the screen into workspace-screen-views.
  const screen = readFileSync(new URL("../ui/workspace-screen-views.ts", import.meta.url), "utf8");
  assert.match(screen, /tagItems\(/);
  assert.match(screen, /headingItems\(/);
  assert.match(screen, /PALETTE_COMMANDS/);
  assert.match(screen, /runCommand\(/);
});
