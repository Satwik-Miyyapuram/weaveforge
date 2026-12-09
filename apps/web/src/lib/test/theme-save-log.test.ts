import { test } from "node:test";
import assert from "node:assert/strict";
import { withAppLogs } from "@/lib/error-report/test/capture-app-logs";
import { persistThemeChange } from "@/lib/theme/theme-persistence";

test("a failed appearance save is logged, not thrown or swallowed (11-09)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await withAppLogs(async (logs) => {
    Object.assign((globalThis as { window: object }).window, { matchMedia: () => ({ matches: false }) });
    // No container is built in a unit test, so the save fails the way it does
    // before sign-in completes.
    persistThemeChange({ mode: "dark" }, { apply: false });
    assert.doesNotThrow(() => t.mock.timers.tick(600));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.source, "appearance");
    assert.equal(logs[0]?.level, "warn");
    assert.match(String(logs[0]?.detail), /container not ready/i);
  });
});

test("closing the window saves an appearance change still on its debounce, once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await withAppLogs(async (logs) => {
    const events = new EventTarget();
    Object.assign((globalThis as { window: object }).window, {
      matchMedia: () => ({ matches: false }),
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    });
    persistThemeChange({ mode: "light" }, { apply: false });
    // The desktop close fires pagehide before the 600 ms debounce runs out.
    events.dispatchEvent(new Event("pagehide"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(logs.length, 1, "the save started on pagehide");
    t.mock.timers.tick(600);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(logs.length, 1, "the debounce does not save it again");
  });
});
