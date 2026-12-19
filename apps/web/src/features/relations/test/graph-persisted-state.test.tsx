/**
 * The graph's saved settings are never overwritten by a failed load (26-01),
 * and an edit made just before leaving is still saved, to the project it was
 * made in (26-02).
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import type { GraphPersistedState } from "@weaveforge/core";

import {
  useGraphPersistedState,
  writeGraphStateCache,
  type GraphSettingsStore,
} from "../application/use-graph-persisted-state";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Handle = ReturnType<typeof useGraphPersistedState>;

/** A store that records saves and can fail its load. */
function store(opts: { failLoad?: boolean } = {}) {
  const saves: { projectId: string; state: GraphPersistedState }[] = [];
  const graph: GraphSettingsStore = {
    getSettings: async () => {
      if (opts.failLoad) throw new Error("network down");
      return null;
    },
    saveSettings: async (projectId, state) => void saves.push({ projectId, state }),
  };
  return { graph, saves };
}

const mounted: ReturnType<typeof create>[] = [];
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

let nextProject = 0;
/** A project id no earlier test used, since the hook caches state per project. */
const freshProject = () => `p-${process.pid}-${++nextProject}`;

function mount(graph: GraphSettingsStore, projectId: string) {
  let handle: Handle | null = null;
  function Probe({ id }: { id: string }) {
    handle = useGraphPersistedState(id, graph);
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(createElement(Probe, { id: projectId }));
  });
  mounted.push(renderer);
  return {
    handle: () => handle!,
    switchTo: (id: string) => act(() => renderer.update(createElement(Probe, { id }))),
    unmount: () => {
      mounted.splice(mounted.indexOf(renderer), 1);
      act(() => renderer.unmount());
    },
  };
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

test("a load that fails never saves over the stored settings (26-01)", async () => {
  const { graph, saves } = store({ failLoad: true });
  const view = mount(graph, freshProject());
  await wait(10);
  assert.match(view.handle().error ?? "", /network down/);
  act(() => view.handle().setLocalDepth(3));
  await wait(700);
  view.unmount();
  assert.deepEqual(saves, []);
});

test("a load that succeeds saves an edit after the debounce", async () => {
  const { graph, saves } = store();
  const project = freshProject();
  const view = mount(graph, project);
  await wait(10);
  act(() => view.handle().setLocalDepth(3));
  await wait(700);
  assert.equal(saves.length, 1);
  assert.equal(saves[0]!.projectId, project);
  assert.equal(saves[0]!.state.localDepth, 3);
  view.unmount();
  assert.equal(saves.length, 1, "nothing left to flush once saved");
});

test("an edit made just before unmount is still saved (26-02)", async () => {
  const { graph, saves } = store();
  const project = freshProject();
  const view = mount(graph, project);
  await wait(10);
  act(() => view.handle().setLocalDepth(4));
  view.unmount();
  await wait(10);
  assert.deepEqual(
    saves.map((s) => [s.projectId, s.state.localDepth]),
    [[project, 4]],
  );
});

test("an edit made just before a project switch is saved to the old project (26-02)", async () => {
  const { graph, saves } = store();
  const first = freshProject();
  const second = freshProject();
  const view = mount(graph, first);
  await wait(10);
  act(() => view.handle().setLocalDepth(5));
  view.switchTo(second);
  await wait(700);
  assert.deepEqual(
    saves.map((s) => [s.projectId, s.state.localDepth]),
    [[first, 5]],
  );
});

test("an edit still on the debounce is saved on pagehide: a reload runs no unmount", async () => {
  const g = globalThis as { window?: unknown };
  const before = g.window;
  const win = new EventTarget();
  g.window = win;
  try {
    const { graph, saves } = store();
    const project = freshProject();
    const view = mount(graph, project);
    await wait(10);
    act(() => view.handle().setLocalDepth(6));
    win.dispatchEvent(new Event("pagehide"));
    await wait(10);
    assert.deepEqual(saves.map((s) => [s.projectId, s.state.localDepth]), [[project, 6]]);
    view.unmount();
    await wait(700);
    assert.equal(saves.length, 1, "saved once, not again on unmount or by the timer");
  } finally {
    g.window = before;
  }
});

test("no edit, no save on unmount", async () => {
  const { graph, saves } = store();
  const view = mount(graph, freshProject());
  await wait(10);
  view.unmount();
  await wait(10);
  assert.deepEqual(saves, []);
});

test("an edit made while the load is in flight is kept and saved (P2-219)", async () => {
  let settle: (v: GraphPersistedState | null) => void = () => {};
  const saves: { projectId: string; state: GraphPersistedState }[] = [];
  const graph: GraphSettingsStore = {
    getSettings: () => new Promise((resolve) => (settle = resolve)),
    saveSettings: async (projectId, state) => void saves.push({ projectId, state }),
  };
  const project = freshProject();
  const view = mount(graph, project);
  act(() => view.handle().setLocalDepth(3));
  await act(async () => { settle(null); });
  assert.equal(view.handle().localDepth, 3, "the load did not replace the edit");
  await wait(700);
  assert.deepEqual(saves.map((s) => [s.projectId, s.state.localDepth]), [[project, 3]]);
});

test("an edit made while a save is in flight is still saved on unmount (P2-219)", async () => {
  const pending: (() => void)[] = [];
  const saves: { projectId: string; state: GraphPersistedState }[] = [];
  const graph: GraphSettingsStore = {
    getSettings: async () => null,
    saveSettings: (projectId, state) => {
      saves.push({ projectId, state });
      return new Promise<void>((resolve) => pending.push(resolve));
    },
  };
  const project = freshProject();
  const view = mount(graph, project);
  await wait(10);
  act(() => view.handle().setLocalDepth(3));
  await wait(700);
  assert.equal(saves.length, 1, "the first save started");
  act(() => view.handle().setLocalDepth(6));
  await act(async () => { pending.shift()!(); });
  view.unmount();
  assert.deepEqual(saves.map((s) => s.state.localDepth), [3, 6]);
});
test("a remount paints the cached settings on its first render (T2 graph build reuse)", () => {
  const host = globalThis as { localStorage?: Storage };
  const had = host.localStorage;
  const items = new Map<string, string>();
  host.localStorage ??= {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  } as Storage;
  try {
    const projectId = freshProject();
    writeGraphStateCache(projectId, {
      settings: { layout: "timeline" },
      selectedLists: [],
      selectedTags: [],
      localSeed: null,
      localDepth: 1,
      pinned: {},
    } as unknown as GraphPersistedState);
    const { graph } = store();
    const layouts: string[] = [];
    function Probe() {
      layouts.push(useGraphPersistedState(projectId, graph).settings.layout);
      return null;
    }
    act(() => {
      mounted.push(create(createElement(Probe)));
    });
    assert.equal(layouts[0], "timeline");
  } finally {
    if (!had) delete host.localStorage;
  }
});

test("a cache left by a deleted project of the same name is dropped once the store has nothing, with an edit made on it", async () => {
  const host = globalThis as { localStorage?: Storage };
  const had = host.localStorage;
  const items = new Map<string, string>();
  host.localStorage ??= {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  } as Storage;
  try {
    const project = freshProject();
    writeGraphStateCache(project, {
      settings: { hideOrphans: false },
      selectedLists: [],
      selectedTags: [],
      localSeed: null,
      localDepth: 1,
      pinned: {},
    } as unknown as GraphPersistedState);
    let settle: (v: GraphPersistedState | null) => void = () => {};
    const saves: { projectId: string; state: GraphPersistedState }[] = [];
    const graph: GraphSettingsStore = {
      getSettings: () => new Promise((resolve) => (settle = resolve)),
      saveSettings: async (projectId, state) => void saves.push({ projectId, state }),
    };
    const view = mount(graph, project);
    assert.equal(view.handle().settings.hideOrphans, false, "the cache paints first");
    act(() => view.handle().setLocalDepth(3));
    await act(async () => { settle(null); });
    assert.equal(view.handle().settings.hideOrphans, true, "the defaults replace the stale cache");
    await wait(700);
    view.unmount();
    assert.deepEqual(saves.filter((s) => s.state.settings.hideOrphans === false), [], "the stale settings are never saved");
  } finally {
    if (!had) delete host.localStorage;
  }
});
