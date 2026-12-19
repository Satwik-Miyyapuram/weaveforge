/**
 * The Experiments card read "1 running · 8 total" over a big "3" captioned
 * "experiments done", while every other progress card reads "x / y" and a
 * percentage, so the reader could not tell what 3 meant (design D22, DA-127).
 * It now reads like the mock's Plan card: "Experiments 3 of 8", a bar, and a
 * "1 running" chip; the Report card uses the same layout.
 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { renderDashboardCard, type CardRenderProps } from "../ui/cards/card-renderers";
import { buildDashboardStats } from "../application/parts";
import type { DashboardStats } from "../application/parts";
import { loadTestCore } from "@/lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

const stats = {
  experiments: { done: 3, total: 8, pct: 38, running: 1 },
  report: { done: 2, total: 5, pct: 40 },
} as DashboardStats;
const markup = (type: "experiments-summary" | "report-progress") =>
  renderToStaticMarkup(
    <>{renderDashboardCard(type, { stats, supervision: null, item: { h: 3 } as CardRenderProps["item"], supervisees: [] })}</>,
  );

test("the Experiments card reads like the mock's Plan card: label, x of y, bar, running chip", () => {
  const html = markup("experiments-summary");
  assert.match(html, /href="\/experiments"/);
  assert.match(html, /class="hg-prog"/);
  assert.match(html, /<span class="muted">Experiments<\/span><strong>3 of 8<\/strong>/);
  assert.match(html, /class="progress-bar dashboard-stat-bar hg-prog-bar"/);
  assert.match(html, /<span class="state-chip" data-state="active">1 running<\/span>/);
  assert.doesNotMatch(html, />38%<|dashboard-stat-pct/);
});

test("the Report card uses the same layout, with no pixel-font percentage", () => {
  const html = markup("report-progress");
  assert.match(html, /href="\/report"/);
  assert.match(html, /<span class="muted">Report<\/span><strong>2 of 5<\/strong>/);
  assert.match(html, /class="progress-bar dashboard-stat-bar hg-prog-bar"/);
  assert.doesNotMatch(html, />40%<|dashboard-stat-pct/);
});

test("the stats carry the done share of experiments", () => {
  const exp = (status: string) => ({ id: status + Math.random(), name: "x", status, createdAt: "" });
  const built = buildDashboardStats({
    papers: [], sections: [], milestones: [], logEntries: [], relations: [], listCount: 0, tags: [],
    experiments: [exp("done"), exp("running"), exp("planned")],
  } as never);
  assert.deepEqual(built.experiments, { done: 1, total: 3, pct: 33, running: 1 });
});
