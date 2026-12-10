import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { DashboardLayout, DashboardLayoutItem } from "@weaveforge/core";

import { cardShown, keepHiddenCards, visibleLayout } from "../application/parts";

const card = (id: string, type: DashboardLayoutItem["type"]): DashboardLayoutItem => ({
  id,
  type,
  x: 0,
  y: 0,
  w: 6,
  h: 4,
});

const ALL_ON = new Set(["papers", "report", "plan", "experiments", "logbook"]);

describe("dashboard cards follow the module switches", () => {
  it("shows a card whose module is on", () => {
    assert.equal(cardShown("reading-progress", ALL_ON), true);
  });

  it("hides a card whose module is off", () => {
    const on = new Set(["report", "plan", "experiments", "logbook"]);
    assert.equal(cardShown("reading-progress", on), false);
    assert.equal(cardShown("library-snapshot", on), false);
  });

  it("always shows a card that belongs to no module", () => {
    assert.equal(cardShown("needs-attention", new Set()), true);
    assert.equal(cardShown("top-tags", new Set()), true);
  });

  it("drops hidden cards from both breakpoints", () => {
    const layout: DashboardLayout = {
      lg: [card("a", "reading-progress"), card("b", "plan-progress")],
      sm: [card("a", "reading-progress"), card("b", "plan-progress")],
    };
    const shown = visibleLayout(layout, new Set(["plan"]));
    assert.deepEqual(shown.lg.map((c) => c.id), ["b"]);
    assert.deepEqual(shown.sm.map((c) => c.id), ["b"]);
  });

  it("returns the same layout when nothing is hidden", () => {
    const layout: DashboardLayout = { lg: [card("a", "plan-progress")], sm: [card("a", "plan-progress")] };
    assert.equal(visibleLayout(layout, ALL_ON), layout);
  });

  it("keeps hidden cards when the visible ones are rearranged", () => {
    const prev = [card("a", "reading-progress"), card("b", "plan-progress")];
    const moved = [{ ...card("b", "plan-progress"), x: 6 }];
    const next = keepHiddenCards(prev, moved, new Set(["plan"]));
    assert.deepEqual(next.map((c) => c.id).sort(), ["a", "b"]);
    assert.equal(next.find((c) => c.id === "b")?.x, 6);
  });

  it("does not bring back a shown card the grid removed", () => {
    const prev = [card("a", "reading-progress"), card("b", "plan-progress")];
    const next = keepHiddenCards(prev, [], ALL_ON);
    assert.deepEqual(next, []);
  });
});
