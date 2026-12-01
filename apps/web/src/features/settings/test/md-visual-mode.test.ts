/**
 * Markdown Live Preview is off unless the workspace settings say `true`, and a
 * change reaches every subscriber so all open editors switch together.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MD_VISUAL_KEY, readMdVisual, setMdVisual } from "../application/md-visual-mode";
import { workspaceSettings } from "../application/workspace-settings";

test("Live Preview is off by default", () => {
  assert.equal(readMdVisual(), false);
});

test("setMdVisual(true) turns it on and notifies subscribers", () => {
  let calls = 0;
  const unsubscribe = workspaceSettings.subscribe(() => {
    calls += 1;
  });
  try {
    setMdVisual(true);
    assert.equal(readMdVisual(), true);
    assert.ok(calls > 0, "subscriber fired");
  } finally {
    unsubscribe();
    setMdVisual(false);
  }
  assert.equal(readMdVisual(), false);
});

test("a non-boolean stored value reads as off", () => {
  for (const odd of ["yes", 1]) {
    workspaceSettings.set(MD_VISUAL_KEY, odd);
    assert.equal(readMdVisual(), false, `stored ${JSON.stringify(odd)}`);
  }
  setMdVisual(false);
  assert.equal(readMdVisual(), false);
});
