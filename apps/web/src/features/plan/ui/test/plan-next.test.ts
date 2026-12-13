import { test } from "node:test";
import assert from "node:assert/strict";

import { depsProgress, longDate, nextChip, nextMilestone, shortDate } from "../plan-next";

const ms = (id: string, status: string, dependencies: { kind: string; refId?: string; label?: string }[] = []) =>
  ({ id, status, dependencies }) as never;

test("the next milestone is the first one not done, in the order given", () => {
  assert.equal(nextMilestone([ms("a", "done"), ms("b", "blocked"), ms("c", "planned")])?.id, "b");
  assert.equal(nextMilestone([ms("a", "done")]), undefined);
  assert.equal(nextMilestone([]), undefined);
});

test("dependency progress counts cleared milestones, experiments and read papers", () => {
  const m = ms("x", "planned", [
    { kind: "milestone", refId: "m1" },
    { kind: "milestone", refId: "m2" },
    { kind: "experiment", refId: "e1" },
    { kind: "paper", refId: "p1" },
    { kind: "paper", refId: "gone" },
    { kind: "external", label: "Supervisor sign-off" },
  ]);
  const got = depsProgress(
    m,
    [ms("m1", "done"), ms("m2", "in_progress")],
    [{ id: "e1", status: "done" }] as never,
    [{ id: "p1", status: "read" }] as never,
  );
  assert.deepEqual(got, { done: 3, total: 6 });
  assert.equal(depsProgress(ms("y", "planned"), [], [], []), null);
});

test("the next chip says how far off the date is", () => {
  assert.equal(nextChip(null), "Next");
  assert.equal(nextChip(0), "Next · Today");
  assert.equal(nextChip(1), "Next · Tomorrow");
  assert.equal(nextChip(6), "Next · In 6 days");
  assert.equal(nextChip(-1), "Next · 1 day overdue");
  assert.equal(nextChip(-3), "Next · 3 days overdue");
});

test("dates read as the design writes them, on the local calendar day", () => {
  assert.equal(shortDate("2026-10-14"), "14 Oct");
  assert.equal(shortDate("2026-01-01"), "1 Jan");
  assert.equal(longDate("2026-12-18"), "Friday 18 December");
  assert.equal(shortDate("not a date"), "not a date");
});
