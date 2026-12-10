import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { homeChips, homeDate, overdueCount } from "../application/home-header";

describe("home header", () => {
  it("writes the date as weekday, day and month", () => {
    assert.equal(homeDate(new Date(2026, 11, 10)), "Thursday 10 December");
  });

  it("shows overdue as a problem and suggestions as attention", () => {
    assert.deepEqual(homeChips({ overdue: 1, suggestions: 2 }), [
      { label: "1 overdue", state: "problem", href: "/plan" },
      { label: "2 suggestions", state: "attention", href: "/ai-review" },
    ]);
  });

  it("leaves out a chip with nothing to count and says one suggestion", () => {
    assert.deepEqual(homeChips({ overdue: 0, suggestions: 1 }), [{ label: "1 suggestion", state: "attention", href: "/ai-review" }]);
    assert.deepEqual(homeChips({ overdue: 0, suggestions: 0 }), []);
  });

  it("counts the overdue milestones among the attention lines", () => {
    const lines = [
      { label: "3 papers unread", href: "/papers" },
      { label: "Milestone overdue (2026-12-01): Draft", href: "/plan" },
      { label: "Milestone due 2026-12-12: Talk", href: "/plan" },
    ];
    assert.equal(overdueCount(lines), 1);
  });
});
