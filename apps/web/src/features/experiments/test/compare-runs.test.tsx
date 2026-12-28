/**
 * Compare view (mock B, design rules §11): one runs table; a ticked run gets a
 * series colour, its row that tint and its curves; the best ticked value per
 * metric is the green `done` chip; each header says which way is better.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Experiment } from "@weaveforge/core";

import { loadTestCore } from "@/lib/test/load-test-core";
import { compareChips, RunsTable } from "../ui/compare-runs";

before(async () => {
  await loadTestCore();
});

const run = (id: string, status: Experiment["status"], metrics: Record<string, number>, hypothesis?: string): Experiment => ({
  id,
  name: id,
  hypothesis,
  status,
  config: {},
  metrics,
  artifacts: [],
  createdAt: "2026-12-01T00:00:00Z",
});
const RUNS = [
  run("exp-04", "done", { NLL: 99.1, MIG: 0.12 }, "Graph-prior v1, seed 2"),
  run("exp-02", "done", { NLL: 101.2, MIG: 0.16 }),
  run("exp-06", "failed", { MIG: 0.14 }),
];
const KEYS = ["MIG", "NLL"];

function html(selected: string[], sortKey: string | null = null) {
  return renderToStaticMarkup(
    <RunsTable rows={RUNS} metricKeys={KEYS} selected={selected} onToggle={() => {}} sortKey={sortKey} sortDir="asc" onSort={() => {}} picked="NLL" />,
  );
}

test("a ticked run's row carries its series colour and a checked tick", () => {
  const out = html(["exp-04", "exp-02"]);
  assert.match(out, /<div class="cx-row is-on" style="--run:#[0-9a-f]{6}"><label class="cx-tick"><input class="wf-check" type="checkbox" aria-label="Compare exp-04" checked=""/);
  assert.match(out, /<div class="cx-row"><label class="cx-tick"><input class="wf-check" type="checkbox" aria-label="Compare exp-06"/);
  assert.match(out, /<span class="cx-run"><a[^>]*><b>exp-04<\/b><\/a><span class="muted">Graph-prior v1, seed 2<\/span><\/span>/);
});

test("status is a state chip", () => {
  const out = html([]);
  assert.match(out, /<span class="cx-st"><span class="state-chip" data-state="done">Done<\/span><\/span>/);
  assert.match(out, /<span class="state-chip" data-state="problem">Failed<\/span>/);
});

test("the best ticked value per metric is a done chip, by the metric's direction", () => {
  const out = html(["exp-04", "exp-02"]);
  // NLL: lower wins (99.1); MIG: higher wins (0.16).
  assert.match(out, /data-k="NLL"[^>]*><span class="state-chip" data-state="done">99\.100<\/span>/);
  assert.match(out, /data-k="MIG"[^>]*><span class="state-chip" data-state="done">0\.1600<\/span>/);
  assert.doesNotMatch(out, /data-state="done">101/);
});

test("a missing value is a muted dash; the phone's picked metric is marked", () => {
  const out = html([]);
  assert.match(out, /<span class="cx-v is-none" data-k="NLL" data-on="true">—<\/span>/);
  assert.match(out, /<span class="cx-v" data-k="MIG">0\.1400<\/span>/);
});

test("headers sort and say which way is better", () => {
  const out = html([], "NLL");
  assert.match(out, /<div class="cx-row cx-head"><span><\/span><span>Run<\/span><span>Status<\/span>/);
  assert.match(out, /<button type="button" title="higher is better" class="wf-link">MIG<svg/);
  assert.match(out, /<button type="button" title="lower is better" aria-sort="ascending" class="wf-link">NLL<svg/);
});

test("the header chips count ticked runs and name the best on the first metric", () => {
  assert.deepEqual(compareChips(RUNS, ["exp-02", "exp-04"], ["NLL", "MIG"]), ["2 ticked", "best NLL: exp-04"]);
  assert.deepEqual(compareChips(RUNS, [], ["NLL"]), ["0 ticked"]);
});
