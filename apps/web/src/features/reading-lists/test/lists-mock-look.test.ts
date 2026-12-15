/** Mock B Lists: a wide rail whose rows fit, `+▾` and `⋯` in the head, and no kind chip on papers. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const css = read("../../../app/styles/lists.css");
const screen = read("../ui/lists-screen.tsx");
const node = read("../ui/list-node.tsx");
const form = read("../ui/add-list-form.tsx");

test("the rail is the mock's width and its one column never grows past the card", () => {
  assert.match(css, /\.lists-two-pane \{[^}]*grid-template-columns: 320px minmax\(0, 1fr\)/);
  assert.match(css, /\.lists-rail \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
});

test("the head offers +▾ (list or sublist) and ⋯ (collapse, expand), not a toolbar of links", () => {
  assert.match(screen, /<AddMenu\b/);
  assert.match(screen, /label: "New sublist"/);
  assert.match(screen, /<MoreMenu\b/);
  assert.match(screen, /label: "Collapse all"/);
  assert.doesNotMatch(screen, /list-tree-toolbar/);
});

test("a new sublist opens the form with its parent picked", () => {
  assert.match(form, /defaultParentId/);
  assert.match(screen, /defaultParentId=/);
});

test("only a note wears a kind chip; a paper row is just its title", () => {
  assert.match(node, /i\.vaultPageId && <span className="list-item-kind list-item-kind--note">note<\/span>/);
  assert.doesNotMatch(node, /"note" : "paper"/);
});
