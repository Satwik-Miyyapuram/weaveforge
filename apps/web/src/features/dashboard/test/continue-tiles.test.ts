import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { continueChip } from "../application/continue-tiles";

const now = new Date("2026-12-10T12:00:00Z");

describe("Continue tiles", () => {
  it("say Reading for a paper", () => {
    assert.deepEqual(continueChip({ kind: "paper", href: "/reader?paper=a", title: "A", at: now.toISOString() }, now), { label: "Reading", state: "active" });
  });

  it("say when a note was edited", () => {
    const at = (iso: string) => ({ kind: "note" as const, href: "/notes?page=b", title: "B", at: iso });
    assert.deepEqual(continueChip(at("2026-12-10T08:00:00Z"), now), { label: "Edited today", state: "idle" });
    assert.deepEqual(continueChip(at("2026-12-09T08:00:00Z"), now), { label: "Edited yesterday", state: "idle" });
    assert.deepEqual(continueChip(at("2026-12-01T08:00:00Z"), now), { label: "Edited 9 days ago", state: "idle" });
  });

  it("say Run for an experiment", () => {
    assert.deepEqual(continueChip({ kind: "experiment", href: "/experiments/c", title: "C", at: now.toISOString() }, now), { label: "Run", state: "active" });
  });
});
