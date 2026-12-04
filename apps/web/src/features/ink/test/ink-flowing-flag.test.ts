// `ink.flowingPages` flows ink notes; it is on unless set to false.
import assert from "node:assert/strict";
import test from "node:test";

import { workspaceSettings } from "@/features/settings/application/workspace-settings";

import { INK_FLOWING_PAGES_KEY, inkFlowingPages, subscribeInkFlowingPages } from "../application/ink-flowing-flag";

test("flowing pages are on by default and only false turns them off", () => {
  assert.deepEqual(INK_FLOWING_PAGES_KEY, ["ink", "flowingPages"]);
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, undefined);
  assert.equal(inkFlowingPages(), true);
  for (const value of ["false", 0, null, {}, true]) {
    workspaceSettings.set(INK_FLOWING_PAGES_KEY, value);
    assert.equal(inkFlowingPages(), true);
  }
  workspaceSettings.set(INK_FLOWING_PAGES_KEY, false);
  assert.equal(inkFlowingPages(), false);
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
