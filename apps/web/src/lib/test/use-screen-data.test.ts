/**
 * The screen-data hook's two asynchronous writers.
 *
 * `useScreenData` shows a cached payload instantly and revalidates behind it,
 * which means three things can write to the same state: a memory-cache hit, an
 * IndexedDB restore, and the network. Only the network is allowed to be the
 * final word, and only the newest network answer counts. Both rules were
 * unenforced (review-2 C3/C6), and neither had a test until this file.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import type { Project } from "@weaveforge/core";

import { useScreenData } from "@/lib/hooks/use-screen-data";
import {
  clearAllScreenCaches,
  clearScreenCachesForScreens,
  screenCacheKey,
  setScreenCache,
} from "@/lib/cache/parts-2";
import { cacheRepo, closeAppDb } from "@/lib/cache/parts-1";
import { ProjectContext } from "@/features/projects/ui/project-provider";
import { ScreenActiveContext } from "@/lib/hooks/use-screen-active";
import { createFakeIndexedDb } from "./fake-indexeddb.js";
import { renderHook } from "./react-harness.js";

interface Payload {
  label: string;
}

const PROJECT_ID = "p1";
const SCREEN = "papers";
const CACHE_KEY = screenCacheKey(PROJECT_ID, SCREEN);

/** The wrapper the hook needs: a project, without standing up the container. */
function withProject(children: ReactNode) {
  const project = { id: PROJECT_ID, name: "Project" } as unknown as Project;
  return createElement(
    ProjectContext.Provider,
    {
      value: {
        projects: [project],
        current: project,
        loading: false,
        setProject: () => {},
        refresh: async () => [project],
      },
    },
    children,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test("screen data: a cold screen is fetched and kept in the memory cache", async () => {
  clearAllScreenCaches();
  const harness = await renderHook(
    () => useScreenData<Payload>(SCREEN, async () => ({ label: "fresh" })),
    undefined,
    { wrapper: withProject },
  );
  await harness.flush();
  assert.equal(harness.current.data?.label, "fresh");
  assert.equal(harness.current.loading, false);
  assert.equal(harness.current.error, null);
  await harness.unmount();
});

test("screen data: a fresh memory cache answers without touching the network", async () => {
  clearAllScreenCaches();
  setScreenCache(CACHE_KEY, { label: "cached" }, Date.now());
  let loads = 0;
  const harness = await renderHook(
    () =>
      useScreenData<Payload>(SCREEN, async () => {
        loads += 1;
        return { label: "network" };
      }),
    undefined,
    { wrapper: withProject },
  );
  await harness.flush();
  assert.equal(harness.current.data?.label, "cached");
  assert.equal(loads, 0, "a payload fetched seconds ago is not refetched on mount");
  await harness.unmount();
});

test("screen data: an IndexedDB payload is shown while the network is still out", async () => {
  // The other half of the rule above: the restore must still work. Guarding it
  // with the same counter the network path bumps would drop every payload it
  // reads, because the reload effect runs after this one — turning "offline
  // reopen paints instantly" into "offline reopen paints nothing".
  clearAllScreenCaches();
  const idb = createFakeIndexedDb();
  idb.seed("screens", CACHE_KEY, {
    version: 1,
    fetchedAt: Date.now(),
    value: { label: "restored" } satisfies Payload,
  });
  idb.install();
  try {
    const gate = deferred<Payload>();
    const harness = await renderHook(
      () => useScreenData<Payload>(SCREEN, () => gate.promise),
      undefined,
      { wrapper: withProject },
    );

    await idb.settle(harness.flush);
    assert.equal(
      harness.current.data?.label,
      "restored",
      "a stored payload is what makes a cold, offline start paint something",
    );
    await harness.unmount();
  } finally {
    idb.uninstall();
    clearAllScreenCaches();
  }
});

test("screen data: an IndexedDB payload cannot overwrite a fresher network answer", async () => {
  // The restore is slower than it looks on a cold start: opening the database
  // and reading the key are two steps. If it is allowed to write whenever it
  // lands, a week-old payload replaces the data that just arrived — and because
  // it is stamped with its own fetch time, the revalidation that would have
  // repaired it is suppressed too.
  clearAllScreenCaches();
  const idb = createFakeIndexedDb();
  idb.seed("screens", CACHE_KEY, {
    version: 1,
    fetchedAt: Date.now(),
    value: { label: "stale" } satisfies Payload,
  });
  idb.install();
  try {
    const gate = deferred<Payload>();
    const harness = await renderHook(
      () => useScreenData<Payload>(SCREEN, () => gate.promise),
      undefined,
      { wrapper: withProject },
    );

    gate.resolve({ label: "fresh" });
    await harness.flush();
    assert.equal(harness.current.data?.label, "fresh");

    // Only now does the IndexedDB read come back.
    await idb.settle(harness.flush);
    assert.equal(
      harness.current.data?.label,
      "fresh",
      "a payload restored after a completed load must be dropped, not applied",
    );
    await harness.unmount();
  } finally {
    idb.uninstall();
    clearAllScreenCaches();
  }
});

test("screen data: two overlapping reloads keep the newest answer", async () => {
  // Switching projects, or a manual refresh while the mount load is in flight,
  // leaves two requests open. Without a request identity the slower one wins,
  // and a project switch can paint the previous project's screen.
  clearAllScreenCaches();
  const first = deferred<Payload>();
  const second = deferred<Payload>();
  const queue = [first.promise, second.promise];
  let started = 0;
  const load = () => queue[Math.min(started++, queue.length - 1)]!;

  const harness = await renderHook(() => useScreenData<Payload>(SCREEN, load), undefined, {
    wrapper: withProject,
  });
  assert.equal(started, 1, "the mount load is in flight");

  const reloaded = harness.current.reload();
  assert.equal(started, 2, "the refresh started a second request");

  second.resolve({ label: "newest" });
  await reloaded;
  await harness.flush();
  assert.equal(harness.current.data?.label, "newest");

  // The first request finally answers, after the newer one already landed.
  first.resolve({ label: "oldest" });
  await harness.flush();
  assert.equal(
    harness.current.data?.label,
    "newest",
    "a superseded request must not overwrite the answer that replaced it",
  );
  await harness.unmount();
});

test("screen data: a failed load is written to the app log, not only to state", async () => {
  clearAllScreenCaches();
  const reports: { source: string; message: string }[] = [];
  const originalWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    weaveforge: {
      fetchTitle: () => Promise.resolve({}),
      reportAppLog: (entry: { source: string; message: string }) => void reports.push(entry),
    },
  };
  try {
    const harness = await renderHook(
      () =>
        useScreenData<Payload>(SCREEN, async () => {
          throw new Error("current transaction is aborted, commands ignored until end of transaction block");
        }),
      undefined,
      { wrapper: withProject },
    );
    await harness.flush();
    assert.match(harness.current.error ?? "", /transaction is aborted/);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.source, "screen");
    assert.match(reports[0]?.message ?? "", /papers.*transaction is aborted/);
    await harness.unmount();
  } finally {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

for (const [label, thrown] of [
  ["a network failure", new TypeError("Failed to fetch")],
  ["a PostgREST refusal", { code: "42501", details: null, hint: null, message: "permission denied for table papers" }],
] as const) {
  test(`screen data: ${label} is left to the request log, not logged twice`, async () => {
    // The request log already wrote this one when the request failed (xlog-15).
    clearAllScreenCaches();
    const reports: { source: string }[] = [];
    const originalWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      location: { origin: "http://localhost:3000" },
      weaveforge: {
        fetchTitle: () => Promise.resolve({}),
        reportAppLog: (entry: { source: string }) => void reports.push(entry),
      },
    };
    try {
      const harness = await renderHook(
        () =>
          useScreenData<Payload>(SCREEN, async () => {
            throw thrown;
          }),
        undefined,
        { wrapper: withProject },
      );
      await harness.flush();
      assert.ok(harness.current.error, "the screen still shows the error");
      assert.deepEqual(reports.filter((r) => r.source === "screen"), []);
      await harness.unmount();
    } finally {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });
}

test("screen data: refresh goes past the repository memo, not only the screen cache", async () => {
  // `refresh` exists for a write the write-watch did not see. That write left
  // the repository memo stale too, so clearing only the screen cache reloaded
  // the same old payload from the memo.
  clearAllScreenCaches();
  let stored = "before";
  const repo = cacheRepo({ list: async () => stored }, ["list"], [], () => PROJECT_ID);
  const harness = await renderHook(
    () => useScreenData<Payload>(SCREEN, async () => ({ label: await repo.list() })),
    undefined,
    { wrapper: withProject },
  );
  await harness.flush();
  assert.equal(harness.current.data?.label, "before");

  stored = "after";
  await harness.current.refresh();
  await harness.flush();
  assert.equal(harness.current.data?.label, "after");
  await harness.unmount();
});

test("screen data: a payload cleared just before mount is not restored (xapi-13)", async () => {
  // The clear deletes the stored payload asynchronously. A mount that reads
  // IndexedDB before that delete lands used to paint the payload the write
  // had just made stale.
  clearAllScreenCaches();
  const idb = createFakeIndexedDb();
  idb.seed("screens", CACHE_KEY, {
    version: 1,
    fetchedAt: Date.now(),
    value: { label: "stale" } satisfies Payload,
  });
  closeAppDb(); // a handle cached by an earlier test points at its fake
  idb.install();
  try {
    clearScreenCachesForScreens(PROJECT_ID, [SCREEN]);
    const gate = deferred<Payload>();
    const harness = await renderHook(
      () => useScreenData<Payload>(SCREEN, () => gate.promise),
      undefined,
      { wrapper: withProject },
    );
    await idb.settle(harness.flush);
    assert.equal(harness.current.data, null, "the cleared payload stays cleared");
    gate.resolve({ label: "fresh" });
    await harness.flush();
    assert.equal((harness.current.data as Payload | null)?.label, "fresh");
    await harness.unmount();
  } finally {
    idb.uninstall();
    clearAllScreenCaches();
  }
});

test("screen data: a payload for another screen is still restored after a clear", async () => {
  clearAllScreenCaches();
  const idb = createFakeIndexedDb();
  idb.seed("screens", CACHE_KEY, {
    version: 1,
    fetchedAt: Date.now(),
    value: { label: "restored" } satisfies Payload,
  });
  closeAppDb(); // a handle cached by an earlier test points at its fake
  idb.install();
  try {
    clearScreenCachesForScreens(PROJECT_ID, ["logbook"]);
    const gate = deferred<Payload>();
    const harness = await renderHook(
      () => useScreenData<Payload>(SCREEN, () => gate.promise),
      undefined,
      { wrapper: withProject },
    );
    await idb.settle(harness.flush);
    assert.equal(harness.current.data?.label, "restored");
    await harness.unmount();
  } finally {
    idb.uninstall();
    clearAllScreenCaches();
  }
});

test("screen data: a clear that starts while the restore is reading drops what it read", async () => {
  clearAllScreenCaches();
  const idb = createFakeIndexedDb();
  idb.seed("screens", CACHE_KEY, {
    version: 1,
    fetchedAt: Date.now(),
    value: { label: "stale" } satisfies Payload,
  });
  closeAppDb(); // a handle cached by an earlier test points at its fake
  idb.install();
  try {
    const gate = deferred<Payload>();
    const harness = await renderHook(
      () => useScreenData<Payload>(SCREEN, () => gate.promise),
      undefined,
      { wrapper: withProject },
    );
    // The read is queued ahead of this delete, so it still finds the payload.
    clearScreenCachesForScreens(PROJECT_ID, [SCREEN]);
    await idb.settle(harness.flush);
    assert.equal(harness.current.data, null, "a payload read across a clear is not painted");
    await harness.unmount();
  } finally {
    idb.uninstall();
    clearAllScreenCaches();
  }
});

test("screen data: a screen mounted after a hover prefetch does not fetch again (xapi-14)", async () => {
  // The prefetch warms the repository memo, not the screen cache: screens
  // shape their payloads differently from the facades' loaders. The mount's
  // load then answers from the memo.
  clearAllScreenCaches();
  let fetches = 0;
  const repo = cacheRepo(
    {
      list: async () => {
        fetches += 1;
        return "rows";
      },
    },
    ["list"],
    [],
    () => PROJECT_ID,
  );
  await repo.list();
  const harness = await renderHook(
    () => useScreenData<Payload>(SCREEN, async () => ({ label: await repo.list() })),
    undefined,
    { wrapper: withProject },
  );
  await harness.flush();
  assert.equal(harness.current.data?.label, "rows");
  assert.equal(fetches, 1);
  await harness.unmount();
});

test("screen data: a stale memory cache is shown at once and refreshed behind it", async () => {
  clearAllScreenCaches();
  setScreenCache(CACHE_KEY, { label: "stale" }, 0);
  const network = deferred<Payload>();
  const harness = await renderHook(() => useScreenData<Payload>(SCREEN, () => network.promise), undefined, {
    wrapper: withProject,
  });
  assert.equal(harness.current.data?.label, "stale", "painted from the cache, not a loader");
  assert.equal(harness.current.loading, false);
  network.resolve({ label: "fresh" });
  await harness.flush();
  assert.equal(harness.current.data?.label, "fresh");
  await harness.unmount();
});

function withProjectAt(active: () => boolean) {
  return (children: ReactNode) =>
    withProject(createElement(ScreenActiveContext.Provider, { value: active() }, children));
}

test("screen data: a kept-alive screen reloads when it comes back, and only then", async () => {
  clearAllScreenCaches();
  let active = true;
  let loads = 0;
  const harness = await renderHook(
    () =>
      useScreenData<Payload>(SCREEN, async () => {
        loads += 1;
        return { label: `load ${loads}` };
      }),
    undefined,
    { wrapper: withProjectAt(() => active) },
  );
  await harness.flush();
  assert.equal(loads, 1);
  active = false;
  await harness.rerender(undefined);
  // An app write while it was hidden clears its cache (cache_invalidation).
  clearScreenCachesForScreens(PROJECT_ID, [SCREEN]);
  await harness.flush();
  assert.equal(loads, 1, "a hidden screen does not fetch");
  active = true;
  await harness.rerender(undefined);
  await harness.flush();
  assert.equal(loads, 2, "back on show, the cleared payload is fetched again");
  assert.equal(harness.current.data?.label, "load 2");
  await harness.unmount();
});

test("screen data: coming back inside the freshness window does not fetch", async () => {
  clearAllScreenCaches();
  let active = true;
  let loads = 0;
  const harness = await renderHook(
    () =>
      useScreenData<Payload>(SCREEN, async () => {
        loads += 1;
        return { label: "x" };
      }),
    undefined,
    { wrapper: withProjectAt(() => active) },
  );
  await harness.flush();
  active = false;
  await harness.rerender(undefined);
  active = true;
  await harness.rerender(undefined);
  await harness.flush();
  assert.equal(loads, 1);
  await harness.unmount();
});

test("screen data: marks the screen shown once its data is on screen", async () => {
  clearAllScreenCaches();
  performance.clearMarks();
  const network = deferred<Payload>();
  const harness = await renderHook(() => useScreenData<Payload>(SCREEN, () => network.promise), undefined, {
    wrapper: withProject,
  });
  assert.equal(performance.getEntriesByName(`wf:screen:${SCREEN}:shown`, "mark").length, 0, "loader still up");
  network.resolve({ label: "fresh" });
  await harness.flush();
  assert.equal(performance.getEntriesByName(`wf:screen:${SCREEN}:shown`, "mark").length, 1);
  await harness.unmount();
});

function withProjectState(state: () => { current: Project | null; loading: boolean }) {
  return function WithProjectState(children: ReactNode) {
    return createElement(
      ProjectContext.Provider,
      { value: { projects: [], ...state(), setProject: () => {}, refresh: async () => [] } },
      children,
    );
  };
}

test("screen data: no fetch while the project list is still loading with no project; one once it lands", async () => {
  clearAllScreenCaches();
  const project = { id: PROJECT_ID, name: "Project" } as unknown as Project;
  let state: { current: Project | null; loading: boolean } = { current: null, loading: true };
  let loads = 0;
  const harness = await renderHook(
    () =>
      useScreenData<Payload>(SCREEN, async () => {
        loads += 1;
        return { label: "fresh" };
      }),
    undefined,
    { wrapper: withProjectState(() => state) },
  );
  await harness.flush();
  assert.equal(loads, 0, "a load before the project is known is thrown away (the cache key changes)");
  assert.equal(harness.current.loading, true);
  state = { current: project, loading: false };
  await harness.rerender(undefined);
  await harness.flush();
  assert.equal(loads, 1);
  assert.equal(harness.current.data?.label, "fresh");
  await harness.unmount();
});

test("screen data: with no project at all, the screen still loads once the list is in", async () => {
  clearAllScreenCaches();
  let loads = 0;
  const harness = await renderHook(
    () =>
      useScreenData<Payload>(SCREEN, async () => {
        loads += 1;
        return { label: "fresh" };
      }),
    undefined,
    { wrapper: withProjectState(() => ({ current: null, loading: false })) },
  );
  await harness.flush();
  assert.equal(loads, 1);
  assert.equal(harness.current.data?.label, "fresh");
  await harness.unmount();
});
