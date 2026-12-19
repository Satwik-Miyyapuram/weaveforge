import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { DashboardLayout, DashboardLayoutItem } from "@weaveforge/core";

import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";
import {
  appendCardPair,
  cardLimits,
  closeLayoutGaps,
  compactLayoutVertical,
  initialDashboardLayout,
  mergeSupervisorCardsIfMissing,
  normalizeSmLayout,
  parseDashboardLayout,
  studentDefaultLg,
  studentDefaultSm,
} from "../application/parts";

// Short names for the Rust calls these tests cover.
const defaultLayout = (supervisor: boolean) =>
  readyCore().dashboardDefaultLayout(supervisor) as DashboardLayout;
const finalizeDashboardLayout = (layout: DashboardLayout) =>
  readyCore().dashboardFinalizeLayout(layout, cardLimits()) as DashboardLayout;
const syncDashboardLayouts = (layout: DashboardLayout) =>
  readyCore().dashboardSyncLayouts(layout, cardLimits()) as DashboardLayout;

before(async () => {
  await loadTestCore();
});

describe("compactLayoutVertical", () => {
  it("removes vertical gaps", () => {
    const items = studentDefaultLg().map((it) =>
      it.id === "plan" ? { ...it, x: 6, y: 8 } : it,
    );
    const compacted = compactLayoutVertical(items, 12);
    const plan = compacted.find((it) => it.id === "plan");
    assert.ok(plan);
    assert.ok(plan.y < 8);
  });
});

describe("normalizeSmLayout", () => {
  it("keeps half-width tiles in a 2-column grid", () => {
    const layout = normalizeSmLayout(studentDefaultSm());
    const reading = layout.find((it) => it.id === "reading");
    const library = layout.find((it) => it.id === "library");
    assert.equal(reading?.w, 2);
    assert.equal(library?.w, 2);
    assert.equal(reading?.x, 0);
    assert.equal(library?.x, 2);
    assert.equal(reading?.y, 6);
    assert.equal(library?.y, 6);
  });

  it("packs cards upward after edits", () => {
    const layout = normalizeSmLayout(
      studentDefaultSm().map((it) => ({ ...it, y: it.y + 20 })),
    );
    assert.equal(layout[0]?.y, 0);
  });

  it("reflows when a card expands to full width", () => {
    const layout = normalizeSmLayout(
      studentDefaultSm().map((it) =>
        it.id === "reading" ? { ...it, w: 4, x: 0, y: 0 } : { ...it, x: 2, y: 0 },
      ),
    );
    const library = layout.find((it) => it.id === "library");
    assert.ok(library);
    assert.ok(library.y >= 2);
  });
});

describe("finalizeDashboardLayout", () => {
  it("does not leave mobile cards at huge y offsets", () => {
    const layout = finalizeDashboardLayout({
      lg: studentDefaultLg(),
      sm: studentDefaultSm().map((it) => ({ ...it, y: it.y + 999 })),
    });
    const maxY = layout.sm.reduce((m, it) => Math.max(m, it.y + it.h), 0);
    assert.ok(maxY < 30);
  });

  it("restores desktop widths when lg layout has mobile-sized cards", () => {
    const layout = finalizeDashboardLayout({
      lg: studentDefaultLg().map((it) => ({ ...it, w: 2, x: it.id === "library" ? 2 : 0 })),
      sm: studentDefaultSm(),
    });
    const reading = layout.lg.find((it) => it.id === "reading");
    assert.ok(reading);
    assert.ok(reading.w >= 3);
  });
});

describe("appendCardPair", () => {
  it("uses the same id on lg and sm", () => {
    const base = defaultLayout(false);
    const next = appendCardPair(base, "top-tags");
    const lgNew = next.lg.find((c) => !base.lg.some((b) => b.id === c.id));
    const smNew = next.sm.find((c) => !base.sm.some((b) => b.id === c.id));
    assert.ok(lgNew);
    assert.ok(smNew);
    assert.equal(lgNew.id, smNew.id);
    assert.equal(lgNew.type, "top-tags");
    assert.equal(smNew.type, "top-tags");
  });
});

describe("syncDashboardLayouts", () => {
  it("repairs orphan sm ids from lg", () => {
    const base = defaultLayout(false);
    const orphanSm = base.sm.filter((c) => c.id !== "reading");
    const synced = syncDashboardLayouts({ lg: base.lg, sm: orphanSm });
    const lgIds = new Set(synced.lg.map((c) => c.id));
    const smIds = new Set(synced.sm.map((c) => c.id));
    assert.equal(lgIds.size, smIds.size);
    for (const id of lgIds) {
      assert.ok(smIds.has(id));
    }
  });

  it("is idempotent after finalize", () => {
    const base = defaultLayout(false);
    const drifted = appendCardPair(base, "top-tags");
    const once = finalizeDashboardLayout(syncDashboardLayouts(drifted));
    const twice = finalizeDashboardLayout(syncDashboardLayouts(once));
    assert.equal(
      once.lg.map((c) => `${c.id}:${c.x},${c.y},${c.w},${c.h}`).join("|"),
      twice.lg.map((c) => `${c.id}:${c.x},${c.y},${c.w},${c.h}`).join("|"),
    );
    assert.equal(
      once.sm.map((c) => `${c.id}:${c.x},${c.y},${c.w},${c.h}`).join("|"),
      twice.sm.map((c) => `${c.id}:${c.x},${c.y},${c.w},${c.h}`).join("|"),
    );
  });
});

describe("mergeSupervisorCardsIfMissing", () => {
  it("adds supervisor cards without removing student cards", () => {
    const student = defaultLayout(false);
    const merged = mergeSupervisorCardsIfMissing(student);
    const types = new Set(merged.lg.map((c) => c.type));
    assert.ok(types.has("reading-progress"));
    assert.ok(types.has("team-roster"));
    assert.ok(types.has("team-attention"));
    assert.ok(types.has("supervisee-snapshot"));
  });

  it("does not duplicate supervisor cards on second merge", () => {
    const student = defaultLayout(false);
    const once = mergeSupervisorCardsIfMissing(student);
    const twice = mergeSupervisorCardsIfMissing(once);
    for (const type of ["team-roster", "team-attention", "supervisee-snapshot"] as const) {
      assert.equal(twice.lg.filter((c) => c.type === type).length, 1);
    }
  });
});

describe("initialDashboardLayout (35-12)", () => {
  const SUP = ["team-roster", "team-attention", "supervisee-snapshot"] as const;

  it("gives a supervisor with no saved layout every supervisor card", () => {
    const types = new Set(initialDashboardLayout(null, true).lg.map((c) => c.type));
    for (const type of SUP) assert.ok(types.has(type), type);
  });

  it("gives a student with no saved layout no supervisor cards", () => {
    const types = new Set(initialDashboardLayout(null, false).lg.map((c) => c.type));
    for (const type of SUP) assert.ok(!types.has(type), type);
  });

  it("keeps a supervisor card the user removed removed", () => {
    const full = initialDashboardLayout(null, true);
    const removed = {
      lg: full.lg.filter((c) => c.type !== "team-roster"),
      sm: full.sm.filter((c) => c.type !== "team-roster"),
    };
    const reopened = initialDashboardLayout(removed, true);
    assert.equal(reopened.lg.filter((c) => c.type === "team-roster").length, 0);
    assert.equal(reopened.sm.filter((c) => c.type === "team-roster").length, 0);
    assert.equal(reopened.lg.length, removed.lg.length);
  });

  it("returns a saved layout's cards unchanged in count", () => {
    const saved = defaultLayout(false);
    assert.equal(initialDashboardLayout(saved, true).lg.length, saved.lg.length);
  });

  it("opens with its gaps closed, so Reset and a first open show the same layout", () => {
    for (const supervisor of [false, true]) {
      const opened = initialDashboardLayout(null, supervisor);
      assert.deepEqual(closeLayoutGaps(opened.lg), opened.lg, `supervisor=${supervisor}`);
    }
  });

  it("Reset and the load-error fallback use the same layout as a first open", () => {
    const screen = readFileSync(fileURLToPath(new URL("../ui/dashboard-screen.tsx", import.meta.url)), "utf8");
    assert.equal(screen.match(/dashboardDefaultLayout\(/g), null, "no second recipe for the default layout");
    assert.equal(screen.match(/initialDashboardLayout\(null, /g)?.length, 2);
  });
});

describe("parseDashboardLayout", () => {
  it("returns null for invalid payloads", () => {
    assert.equal(parseDashboardLayout(null), null);
    assert.equal(parseDashboardLayout({ lg: [] }), null);
  });

  it("keeps the user's cards when one stored item is unknown (35-11)", () => {
    const lg = studentDefaultLg();
    const sm = studentDefaultSm();
    const parsed = parseDashboardLayout({
      lg: [...lg, { id: "x", type: "not-a-type", x: 0, y: 99, w: 1, h: 1 }],
      sm,
    });
    assert.ok(parsed);
    assert.deepEqual(
      parsed.lg.map((c) => c.id).sort(),
      lg.map((c) => c.id).sort(),
    );
  });

  it("parses valid layout", () => {
    const parsed = parseDashboardLayout({
      lg: studentDefaultLg(),
      sm: studentDefaultSm(),
    });
    assert.ok(parsed);
    assert.equal(parsed.lg.length, studentDefaultLg().length);
  });

  it("parses empty layout", () => {
    const parsed = parseDashboardLayout({ lg: [], sm: [] });
    assert.ok(parsed);
    assert.equal(parsed.lg.length, 0);
    assert.equal(parsed.sm.length, 0);
  });
});

describe("mergeRglPositions", () => {
  it("merges react-grid-layout positions into items", () => {
    const items = studentDefaultLg();
    const reading = items.find((it) => it.id === "reading");
    assert.ok(reading);
    const merged = readyCore().dashboardMergeRglPositions(
      items,
      [{ i: "reading", x: 3, y: 1, w: 3, h: 2 }],
      cardLimits(),
      12,
    ) as DashboardLayoutItem[];
    const next = merged.find((it) => it.id === "reading");
    assert.equal(next?.x, 3);
    assert.equal(next?.y, 1);
  });
});

describe("lgLayoutNeedsRepair", () => {
  it("detects desktop cards below min width", () => {
    const items = studentDefaultLg().map((it) =>
      it.id === "reading" ? { ...it, w: 1 } : it,
    );
    assert.ok(readyCore().dashboardLgNeedsRepair(items, cardLimits()));
  });
});

describe("closeLayoutGaps", () => {
  // The layout the design review found in a live account: stat tiles with
  // empty columns between them, a narrowed log, a stretched attention list.
  const saved = [
    { id: "reading", type: "reading-progress" as const, x: 0, y: 0, w: 3, h: 2 },
    { id: "report", type: "report-progress" as const, x: 3, y: 0, w: 3, h: 2 },
    { id: "library", type: "library-snapshot" as const, x: 8, y: 0, w: 4, h: 2 },
    { id: "log", type: "recent-log" as const, x: 3, y: 2, w: 8, h: 3 },
    { id: "attention", type: "needs-attention" as const, x: 0, y: 5, w: 12, h: 3 },
    { id: "plan", type: "plan-progress" as const, x: 1, y: 8, w: 3, h: 2 },
    { id: "experiments", type: "experiments-summary" as const, x: 6, y: 8, w: 3, h: 2 },
  ];

  function holes(items: { x: number; y: number; w: number; h: number }[], cols = 12): number {
    const bottom = Math.max(...items.map((it) => it.y + it.h));
    let empty = 0;
    for (let y = 0; y < bottom; y++) {
      for (let x = 0; x < cols; x++) {
        if (!items.some((it) => x >= it.x && x < it.x + it.w && y >= it.y && y < it.y + it.h)) empty++;
      }
    }
    return empty;
  }

  it("leaves fewer empty cells than packing upward does, keeping every card and never shrinking one", () => {
    const before = holes(compactLayoutVertical(saved.map((it) => ({ ...it })), 12));
    const closed = closeLayoutGaps(saved);
    assert.ok(holes(closed) < before, `${holes(closed)} < ${before}`);
    assert.deepEqual(closed.map((it) => it.id).sort(), saved.map((it) => it.id).sort());
    for (const it of closed) {
      assert.ok(it.h >= saved.find((s) => s.id === it.id)!.h);
      assert.ok(it.x + it.w <= 12);
    }
  });

  it("puts the stat tiles in one row across the top, in their order", () => {
    const closed = closeLayoutGaps(saved);
    const top = closed.filter((it) => it.y === 0).map((it) => it.id);
    assert.deepEqual(top.slice(0, 3), ["reading", "report", "library"]);
  });

  it("does not move the shipped default", () => {
    const lg = studentDefaultLg();
    const closed = closeLayoutGaps(lg);
    assert.deepEqual(
      closed.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
      [...lg].sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y)).map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
    );
  });
});
