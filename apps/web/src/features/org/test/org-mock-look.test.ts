/** Mock B Settings → Organization: a tinted lab card with its member count, then a Members card of rows with role chips. */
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
const brutal = read("../../../app/styles/brutal.css");

test("the lab opens with a purple card: an orange icon box, the lab name and how many members", () => {
  assert.match(panel, /className="org-hero" data-tag-tone="2"/);
  assert.match(panel, /<PeopleIcon \/>/);
  assert.match(panel, /"member" : "members"/);
  assert.match(css, /\.org-hero \{[^}]*background: var\(--status-tint\)/);
  assert.match(css, /\.org-hero \{[^}]*border: var\(--bw, 1px\) solid var\(--bw-line, var\(--line\)\)/);
  assert.match(css, /\.org-hero-icon \{[^}]*width: 70px; height: 70px;[^}]*background: var\(--chip-to-read\)/);
});

test("members sit in a teal Members card, one row each, a role chip at the right", () => {
  assert.match(list, /<section className="org-members" data-tag-tone="1">/);
  assert.match(list, /<h2 className="org-members-title">Members<\/h2>/);
  assert.match(list, /className="state-chip" data-state=\{roleChipState\(/);
  assert.match(css, /\.org-members \{[^}]*background: var\(--status-tint\)/);
  assert.match(css, /\.org-member-row \{[^}]*justify-content: space-between/);
  // Mock B: the card's title is a small muted overline in light, a plain caption in CRT and brutal.
  assert.match(css, /\.org-members-title \{ margin: 0 0 var\(--s2\); font-size: var\(--fs-micro\); line-height: 18px; font-weight: 600; letter-spacing: 0\.06em; color: var\(--muted\); \}/);
  assert.match(brutal, /\[data-theme="crt"\]\) :is\(\.org-members-title, \.account-card-title\) \{ font-size: var\(--fs-xs\); font-weight: 400; letter-spacing: normal; \}/);
});

// Mock B: the page head reads Organization and its only action is ⋯; the panel has no button row or blurb.
test("the lab's actions live in the head's More actions menu", () => {
  assert.match(panel, /createPortal\(\s*<MoreMenu items=\{headItems\} \/>/);
  assert.match(panel, /label: "New account"/);
  assert.match(panel, /label: "Create or join another lab"/);
  assert.match(panel, /label: `Leave \$\{/);
  assert.doesNotMatch(panel, /org-panel-actions|Create \/ join another lab|Share invite codes so others/);
  assert.doesNotMatch(panel, />People<\/h3>/);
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
