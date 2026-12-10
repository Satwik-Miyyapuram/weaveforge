import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { cardHead, renderDashboardCard, type CardRenderProps } from "../ui/cards/card-renderers";
import type { DashboardStats } from "../application/parts";

/** Mock B Home cards: each shows its own figure and links to its page. */
const stats = {
  reading: { done: 17, total: 41, pct: 41 },
  report: { done: 2, total: 5, pct: 40 },
  plan: { done: 3, total: 4, pct: 75 },
  experiments: { done: 6, total: 8, pct: 75, running: 1 },
  attention: [{ label: "Milestone overdue (2026-11-01): Graph-prior module v1", href: "/plan" }],
  recentLog: [
    { id: "a", date: "2026-09-21", preview: "Citation alert", href: "/log?entry=a" },
    { id: "b", date: "2026-09-20", preview: "Older", href: "/log?entry=b" },
  ],
  library: { papers: 41, edges: 3, lists: 2, href: "/papers" },
  topTags: [],
} as DashboardStats;

function html(type: Parameters<typeof renderDashboardCard>[0], h = 3): string {
  const props: CardRenderProps = { stats, supervision: null, item: { h } as CardRenderProps["item"], supervisees: [] };
  return renderToStaticMarkup(<>{renderDashboardCard(type, props)}</>);
}

test("Reading queue shows the unread count", () => {
  const out = html("reading-progress");
  assert.match(out, /href="\/papers"/);
  assert.match(out, />24</);
  assert.match(out, /unread/);
});

test("Report progress still shows its percent", () => {
  assert.match(html("report-progress"), /40%/);
});

test("Progress shows the plan as done of total, then run and report chips", () => {
  const out = html("plan-progress");
  assert.match(out, /3 of 4/);
  assert.match(out, /8 runs/);
  assert.match(out, /1 running/);
  assert.match(out, /Report 40%/);
});

test("Library shows papers and how many are read", () => {
  const out = html("library-snapshot");
  assert.match(out, />41</);
  assert.match(out, /17 read/);
});

test("Needs attention rows carry their state and a button", () => {
  const out = html("needs-attention");
  assert.match(out, /data-state="problem"/);
  assert.match(out, /Graph-prior module v1 overdue/);
  assert.match(out, />Open</);
});

test("Recent log shows the latest entry with a short date", () => {
  const out = html("recent-log");
  assert.match(out, /Mon 21 Sept/);
  assert.match(out, /Citation alert/);
  assert.doesNotMatch(out, /Older/);
});

test("Card heads: the attention card is tinted, Progress and Recent log link to their pages", () => {
  assert.equal(cardHead("needs-attention").state, "attention");
  assert.deepEqual(cardHead("plan-progress").link, { label: "Plan", href: "/plan" });
  assert.deepEqual(cardHead("recent-log").link, { label: "Log", href: "/log" });
  assert.deepEqual(cardHead("top-tags"), {});
});
