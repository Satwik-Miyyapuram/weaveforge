import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { attentionRows, logDate, progressChips } from "../application/home-cards";

describe("Home cards", () => {
  it("turn milestone lines into rows, drop the counts other cards show, and add AI suggestions", () => {
    const rows = attentionRows(
      [
        { label: "3 papers unread", href: "/papers" },
        { label: "Milestone overdue (2026-11-01): Draft", href: "/plan" },
        { label: "Milestone due 2026-12-20: Review", href: "/plan" },
        { label: "1 experiment running", href: "/experiments" },
      ],
      2,
    );
    assert.deepEqual(rows, [
      { label: "Draft overdue", href: "/plan", state: "problem", icon: "flag", action: "Open" },
      { label: "Review due 2026-12-20", href: "/plan", state: "attention", icon: "flag", action: "Open" },
      { label: "2 AI suggestions", href: "/ai-review", state: "attention", icon: "sparkle", action: "Review" },
    ]);
  });

  it("say one AI suggestion, and nothing when there are none", () => {
    assert.equal(attentionRows([], 1)[0]?.label, "1 AI suggestion");
    assert.deepEqual(attentionRows([], 0), []);
  });

  it("count runs, running runs and the report on the Progress card", () => {
    const stats = { experiments: { done: 5, total: 8, pct: 62, running: 1 }, report: { done: 0, total: 6, pct: 0 } };
    assert.deepEqual(progressChips(stats), [
      { label: "8 runs", state: "idle" },
      { label: "1 running", state: "active" },
      { label: "No report", state: "attention" },
    ]);
    const later = { experiments: { done: 1, total: 1, pct: 100, running: 0 }, report: { done: 3, total: 6, pct: 50 } };
    assert.deepEqual(progressChips(later), [
      { label: "1 run", state: "idle" },
      { label: "Report 50%", state: "done" },
    ]);
  });

  it("write a log date like Mon 21 Sept", () => {
    assert.equal(logDate("2026-09-21"), "Mon 21 Sept");
    assert.equal(logDate("not a date"), "not a date");
  });
});
