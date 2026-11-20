/** N13: the tabs `⌘⇧T` can bring back survive a restart, per project. */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { CLOSED_TABS_KEPT, closedTabsKey, readClosedTabs, writeClosedTabs } from "../application/parts";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

function mapStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

test("closed tabs written for a project read back in order", () => {
  const store = mapStore();
  const tabs = [{ kind: "vault_page", id: "a" }, { kind: "paper", id: "p" }];
  writeClosedTabs(store, tabs, "proj-1");
  assert.deepEqual(readClosedTabs(store, "proj-1"), tabs);
  assert.deepEqual(readClosedTabs(store, "proj-2"), [], "another project has its own list");
});

test("the key sits next to the project's layout key", () => {
  assert.equal(closedTabsKey("proj-1"), `${readyCore().layoutStorageKey("proj-1")}.closed`);
  assert.equal(closedTabsKey(null), `${readyCore().layoutStorageKey(undefined)}.closed`);
});

test("only the newest CLOSED_TABS_KEPT are kept", () => {
  const store = mapStore();
  const many = Array.from({ length: CLOSED_TABS_KEPT + 5 }, (_, i) => ({ kind: "vault_page", id: String(i) }));
  writeClosedTabs(store, many, "p");
  const back = readClosedTabs(store, "p");
  assert.equal(back.length, CLOSED_TABS_KEPT);
  assert.equal(back.at(-1)!.id, String(CLOSED_TABS_KEPT + 4));
  assert.equal(back[0]!.id, "5");
});

test("a broken or foreign record reads as no closed tabs, bad entries dropped", () => {
  const store = mapStore();
  store.setItem(closedTabsKey("p"), "{not json");
  assert.deepEqual(readClosedTabs(store, "p"), []);
  store.setItem(closedTabsKey("p"), JSON.stringify({ kind: "x" }));
  assert.deepEqual(readClosedTabs(store, "p"), []);
  store.setItem(closedTabsKey("p"), JSON.stringify([{ kind: "vault_page", id: "ok" }, { kind: 3, id: "x" }, null, "s", { kind: "paper" }]));
  assert.deepEqual(readClosedTabs(store, "p"), [{ kind: "vault_page", id: "ok" }]);
});

test("no storage reads empty and writes nothing", () => {
  assert.deepEqual(readClosedTabs(undefined, "p"), []);
  writeClosedTabs(undefined, [{ kind: "vault_page", id: "a" }], "p");
  const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(readClosedTabs(throwing, "p"), []);
  writeClosedTabs(throwing, [{ kind: "vault_page", id: "a" }], "p");
});
