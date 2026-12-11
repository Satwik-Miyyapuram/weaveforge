/** Mock B Settings → Org: a tinted lab card with its member count, then a Members card of rows with role chips. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { roleChipState } from "../ui/member-tree";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const panel = read("../ui/org-screen.tsx");
const list = read("../ui/member-tree.tsx");
const css = read("../../../app/styles/org.css");
const chartCss = read("../../../app/styles/org-chart.css");

test("the lab opens with a green card: an icon, the lab name and how many members", () => {
  assert.match(panel, /className="org-hero"/);
  assert.match(panel, /<PeopleIcon \/>/);
  assert.match(panel, /"member" : "members"/);
  assert.match(css, /\.org-hero \{[^}]*background: var\(--tint-read\)/);
});

test("members sit in a blue Members card, one row each, a role chip at the right", () => {
  assert.match(list, /<h4 className="org-members-title">Members<\/h4>/);
  assert.match(list, /className="state-chip" data-state=\{roleChipState\(/);
  assert.match(css, /\.org-members \{[^}]*background: var\(--tint-reading\)/);
  assert.match(css, /\.org-member-row \{[^}]*justify-content: space-between/);
});

test("a professor's chip is red, a PhD supervisor's green, everyone else grey", () => {
  assert.equal(roleChipState("professor"), "problem");
  assert.equal(roleChipState("phd"), "done");
  assert.equal(roleChipState("masters"), "idle");
  assert.equal(roleChipState("standalone"), "idle");
});

test("the old tree graph is gone, styles and all", () => {
  assert.doesNotMatch(list, /OrgChart|org-tree/);
  assert.doesNotMatch(chartCss, /\.org-tree|\.org-node|\.org-chart/);
});
