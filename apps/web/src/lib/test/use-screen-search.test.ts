/**
 * A screen's hybrid search waits for typing to pause (0.9.6 perf N10).
 *
 * `searchHybrid` ran on every keystroke, so each character queued an encoder
 * forward pass (20-80 ms of worker CPU) for a query that was already stale.
 * Keyword ranking still answers every keystroke; only the hybrid ask waits.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { AppContainer } from "@/bootstrap";
import { SCREEN_HYBRID_DEBOUNCE_MS, useScreenSearchWith } from "@/lib/hooks/use-screen-search";
import { renderHook } from "./react-harness.js";

function fakeContainer() {
  const hybrid: string[] = [];
  const container = {
    search: {
      ensure: async () => {},
      search: () => [],
      searchHybrid: async (query: string) => {
        hybrid.push(query);
        return [];
      },
    },
  } as unknown as AppContainer;
  return { container: () => container, hybrid };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function withImmediateIdle(fn: () => Promise<void>): Promise<void> {
  const scope = globalThis as { requestIdleCallback?: unknown };
  const original = scope.requestIdleCallback;
  scope.requestIdleCallback = (callback: () => void) => {
    callback();
    return 1;
  };
  try {
    await fn();
  } finally {
    if (original === undefined) delete scope.requestIdleCallback;
    else scope.requestIdleCallback = original;
  }
}

test("fast typing asks the hybrid search once, for the last query", async () => {
  const { container, hybrid } = fakeContainer();
  await withImmediateIdle(async () => {
    const harness = await renderHook((q: string) => useScreenSearchWith(q, ["note"], { container }), "b" as string);
    await harness.flush();
    await harness.rerender("bo");
    await harness.rerender("boi");
    await harness.flush();
    assert.deepEqual(hybrid, [], "nothing asked while typing");
    await wait(SCREEN_HYBRID_DEBOUNCE_MS + 50);
    await harness.flush();
    assert.deepEqual(hybrid, ["boi"]);
    await harness.unmount();
  });
});

test("unmounting before the pause asks nothing", async () => {
  const { container, hybrid } = fakeContainer();
  await withImmediateIdle(async () => {
    const harness = await renderHook((q: string) => useScreenSearchWith(q, ["note"], { container }), "boil");
    await harness.flush();
    await harness.unmount();
    await wait(SCREEN_HYBRID_DEBOUNCE_MS + 50);
    assert.deepEqual(hybrid, []);
  });
});
