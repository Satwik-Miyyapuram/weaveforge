// `ink.flowingPages` flows ink notes; it is off unless set to true.
import assert from "node:assert/strict";
import test from "node:test";

import { workspaceSettings } from "@/features/settings/application/workspace-settings";

import { INK_FLOWING_PAGES_KEY, inkFlowingPages, subscribeInkFlowingPages } from "../application/ink-flowing-flag";

test("flowing pages are off by default and only true turns them on", () => {
  assert.deepEqual(INK_FLOWING_PAGES_KEY, ["ink", "flowingPages"]);
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, undefined);
  assert.equal(inkFlowingPages(), false);
  for (const value of ["true", 1, null, {}, false]) {
    workspaceSettings.set(INK_FLOWING_PAGES_KEY, value);
    assert.equal(inkFlowingPages(), false);
  }
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, true);
  assert.equal(inkFlowingPages(), true);
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, undefined);
});

test("a change to the flag reaches subscribers", () => {
  let calls = 0;
  const stop = subscribeInkFlowingPages(() => {
    calls += 1;
  });
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, true);
  stop();
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, undefined);
  assert.ok(calls >= 1);
});
