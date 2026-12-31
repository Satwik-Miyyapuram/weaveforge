import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isWizardDone,
  markWizardDone,
  ONBOARDING_WIZARD_KEY,
  shouldAutoOpenWizard,
  WIZARD_STEPS,
} from "../application/wizard-state";

describe("onboarding wizard state", () => {
  it("defines four ordered setup steps", () => {
    assert.deepEqual(
      WIZARD_STEPS.map((s) => s.id),
      ["appearance", "project", "integrations", "shortcuts"],
    );
  });

  it("auto-opens only for real first-run users (not docs-demo or webdriver)", () => {
    assert.equal(shouldAutoOpenWizard({ done: false, isDocsDemo: false, isWebDriver: false }), true);
    assert.equal(shouldAutoOpenWizard({ done: true, isDocsDemo: false, isWebDriver: false }), false);
    assert.equal(shouldAutoOpenWizard({ done: false, isDocsDemo: true, isWebDriver: false }), false);
    assert.equal(shouldAutoOpenWizard({ done: false, isDocsDemo: false, isWebDriver: true }), false);
  });

  it("persists completion in storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    assert.equal(isWizardDone(storage), false);
    markWizardDone(storage);
    assert.equal(map.get(ONBOARDING_WIZARD_KEY), "1");
    assert.equal(isWizardDone(storage), true);
  });
});
