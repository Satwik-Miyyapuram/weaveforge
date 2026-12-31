import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DashboardStats } from "../application/parts";
import {
  buildOnboardingSteps,
  dismissOnboarding,
  isOnboardingDismissed,
  ONBOARDING_DISMISSED_KEY,
  shouldShowOnboarding,
} from "../application/onboarding";

function makeStats(overrides: Partial<DashboardStats> = {}): DashboardStats {
  return {
    reading: { done: 0, total: 0, pct: 0 },
    report: { done: 0, total: 0, pct: 0 },
    plan: { done: 0, total: 0, pct: 0 },
    experiments: { done: 0, total: 0, pct: 0, running: 0 },
    attention: [],
    recentLog: [],
    library: { papers: 0, edges: 0, lists: 0, href: "/papers" },
    topTags: [],
    ...overrides,
  };
}

describe("dashboard onboarding checklist", () => {
  it("shows on both fresh and populated projects until dismissed, except in docs-demo", () => {
    assert.equal(shouldShowOnboarding(false, false), true);
    assert.equal(shouldShowOnboarding(true, false), false);
    assert.equal(shouldShowOnboarding(false, true), false);

    const steps = buildOnboardingSteps(makeStats());
    assert.equal(steps.length, 4);
    assert.deepEqual(
      steps.map((s) => [s.id, s.done]),
      [
        ["paper", false],
        ["note", false],
        ["log", false],
        ["customize", false],
      ],
    );
  });

  it("auto-checks steps as project stats populate", () => {
    const partial = makeStats({
      reading: { done: 1, total: 2, pct: 50 },
      library: { papers: 2, edges: 0, lists: 0, href: "/papers" },
    });
    assert.equal(buildOnboardingSteps(partial).find((s) => s.id === "paper")?.done, true);
    assert.equal(buildOnboardingSteps(partial).find((s) => s.id === "log")?.done, false);

    const populated = makeStats({
      reading: { done: 1, total: 2, pct: 50 },
      report: { done: 0, total: 1, pct: 0 },
      experiments: { done: 1, total: 1, pct: 100, running: 0 },
      library: { papers: 2, edges: 1, lists: 1, href: "/papers" },
    });
    assert.equal(buildOnboardingSteps(populated).find((s) => s.id === "paper")?.done, true);
    assert.equal(buildOnboardingSteps(populated).find((s) => s.id === "note")?.done, true);
    assert.equal(buildOnboardingSteps(populated).find((s) => s.id === "log")?.done, true);
  });

  it("persists dismissal in storage and hides the card", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    assert.equal(isOnboardingDismissed(storage), false);
    dismissOnboarding(storage);
    assert.equal(map.get(ONBOARDING_DISMISSED_KEY), "1");
    assert.equal(isOnboardingDismissed(storage), true);
    assert.equal(shouldShowOnboarding(true, false), false);
  });
});
