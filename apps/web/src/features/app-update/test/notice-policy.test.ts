import assert from "node:assert/strict";
import { test } from "node:test";

import type { DesktopAppUpdate } from "@/lib/desktop/desktop-bridge";
import { shouldShowNotice, type NoticeMemory } from "../application/notice-policy";

const status = (over: Partial<DesktopAppUpdate>): DesktopAppUpdate => ({
  phase: "idle",
  current: "0.9.5",
  version: null,
  percent: null,
  error: null,
  notes: null,
  ...over,
});

const fresh: NoticeMemory = { laterVersion: null, dismissedError: null, userStarted: false };

test("a background failure with nothing to install stays quiet", () => {
  const failed = status({ phase: "failed", error: "Could not reach the updater. Try again." });
  assert.equal(shouldShowNotice(failed, fresh), false);
});

test("a failed check the user started shows its error", () => {
  const failed = status({ phase: "failed", error: "Could not reach the updater. Try again." });
  assert.equal(shouldShowNotice(failed, { ...fresh, userStarted: true }), true);
});

test("a failed install shows even when it was not started from the banner", () => {
  const failed = status({ phase: "failed", version: "0.9.6", error: "disk full" });
  assert.equal(shouldShowNotice(failed, { ...fresh, userStarted: true }), true);
});

test("a dismissed error stays hidden, and a different error shows again", () => {
  const failed = status({ phase: "failed", error: "disk full" });
  assert.equal(shouldShowNotice(failed, { ...fresh, userStarted: true, dismissedError: "disk full" }), false);
  assert.equal(shouldShowNotice(failed, { ...fresh, userStarted: true, dismissedError: "old error" }), true);
});

test("Later hides the release it was about, and only that one", () => {
  const available = status({ phase: "available", version: "0.9.6" });
  assert.equal(shouldShowNotice(available, fresh), true);
  assert.equal(shouldShowNotice(available, { ...fresh, laterVersion: "0.9.6" }), false);
  assert.equal(shouldShowNotice(available, { ...fresh, laterVersion: "0.9.5" }), true);
});

test("states with nothing to say show no banner", () => {
  assert.equal(shouldShowNotice(status({ phase: "idle" }), fresh), false);
  assert.equal(shouldShowNotice(status({ phase: "upToDate" }), fresh), false);
  assert.equal(shouldShowNotice(status({ phase: "checking" }), fresh), false);
});
