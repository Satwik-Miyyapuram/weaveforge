/**
 * Polling that rests while the window is hidden (0.9.6 perf L4).
 *
 * The experiments screens reloaded every 5 s while a run was live, even with
 * the app minimised or on another tab. Hidden ticks are now skipped, and coming
 * back refreshes at once so the screen is not 5 s stale.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { useVisibleInterval } from "@/lib/hooks/use-visible-interval";
import { renderHook } from "./react-harness.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A stand-in `document` whose visibility the test flips. */
function fakeDocument() {
  const target = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  target.visibilityState = "visible";
  let listeners = 0;
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = ((...args: Parameters<typeof add>) => {
    listeners += 1;
    add(...args);
  }) as typeof target.addEventListener;
  target.removeEventListener = ((...args: Parameters<typeof remove>) => {
    listeners -= 1;
    remove(...args);
  }) as typeof target.removeEventListener;
  const set = (state: DocumentVisibilityState) => {
    target.visibilityState = state;
    target.dispatchEvent(new Event("visibilitychange"));
  };
  return { doc: target, set, listeners: () => listeners };
}

async function withDocument(fn: (fake: ReturnType<typeof fakeDocument>) => Promise<void>) {
  const scope = globalThis as { document?: unknown };
  const original = scope.document;
  const fake = fakeDocument();
  scope.document = fake.doc;
  try {
    await fn(fake);
  } finally {
    scope.document = original;
  }
}

test("ticks while visible", async () => {
  await withDocument(async () => {
    let ticks = 0;
    const hook = await renderHook(() => useVisibleInterval(true, () => (ticks += 1), 20), {});
    await wait(75);
    await hook.unmount();
    assert.ok(ticks >= 2, `ticks ${ticks}`);
  });
});

test("skips ticks while hidden and refreshes once on return", async () => {
  await withDocument(async (fake) => {
    let ticks = 0;
    const hook = await renderHook(() => useVisibleInterval(true, () => (ticks += 1), 20), {});
    fake.set("hidden");
    await wait(75);
    assert.equal(ticks, 0);
    fake.set("visible");
    assert.equal(ticks, 1);
    await hook.unmount();
  });
});

test("disabled never ticks or listens", async () => {
  await withDocument(async (fake) => {
    let ticks = 0;
    const hook = await renderHook(() => useVisibleInterval(false, () => (ticks += 1), 20), {});
    await wait(50);
    fake.set("visible");
    assert.equal(ticks, 0);
    assert.equal(fake.listeners(), 0);
    await hook.unmount();
  });
});

test("unmount stops the timer and the listener", async () => {
  await withDocument(async (fake) => {
    let ticks = 0;
    const hook = await renderHook(() => useVisibleInterval(true, () => (ticks += 1), 20), {});
    await hook.unmount();
    assert.equal(fake.listeners(), 0);
    await wait(50);
    fake.set("visible");
    assert.equal(ticks, 0);
  });
});
