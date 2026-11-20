import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { layoutForLink, linkOpenFor } from "../application/parts";
import type { PaneLayout } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const A = { kind: "vault_page", id: "a" };
const B = { kind: "vault_page", id: "b" };

function focusedLeaf(layout: PaneLayout) {
  return readyCore().leaves(layout.root).find((leaf) => leaf.id === layout.focusedPaneId)!;
}

test("a plain click opens here, Ctrl/Cmd-click splits, middle-click opens behind", () => {
  assert.equal(linkOpenFor({ button: 0, ctrlKey: false, metaKey: false }), "here");
  assert.equal(linkOpenFor({ button: 0, ctrlKey: true, metaKey: false }), "split");
  assert.equal(linkOpenFor({ button: 0, ctrlKey: false, metaKey: true }), "split");
  assert.equal(linkOpenFor({ button: 1, ctrlKey: false, metaKey: false }), "background");
  assert.equal(linkOpenFor({ button: 2, ctrlKey: false, metaKey: false }), null);
});

test("here is the same as opening the tab", () => {
  const start = readyCore().openTab(readyCore().emptyLayout(), A);
  assert.deepEqual(layoutForLink(start, B, "here"), readyCore().openTab(start, B));
});

test("split opens the link in a new pane beside the current one", () => {
  const start = readyCore().openTab(readyCore().emptyLayout(), A);
  const next = layoutForLink(start, B, "split");
  assert.equal(readyCore().leaves(next.root).length, 2);
  const leaf = focusedLeaf(next);
  assert.equal(readyCore().tabKey(leaf.tabs[leaf.activeIndex]!), readyCore().tabKey(B));
});

test("background adds the tab but keeps the current one showing and focused", () => {
  const start = readyCore().openTab(readyCore().emptyLayout(), A);
  const next = layoutForLink(start, B, "background");
  assert.equal(next.focusedPaneId, start.focusedPaneId);
  const leaf = focusedLeaf(next);
  assert.deepEqual(leaf.tabs.map((t) => t.id), ["a", "b"]);
  assert.equal(readyCore().tabKey(leaf.tabs[leaf.activeIndex]!), readyCore().tabKey(A));
});

test("background on a tab already open leaves the layout showing the same tab", () => {
  const start = readyCore().openTab(readyCore().openTab(readyCore().emptyLayout(), B), A);
  const leaf = focusedLeaf(layoutForLink(start, B, "background"));
  assert.deepEqual(leaf.tabs.map((t) => t.id), ["b", "a"]);
  assert.equal(leaf.tabs[leaf.activeIndex]!.id, "a");
});

test("background into an empty pane still opens the tab", () => {
  const leaf = focusedLeaf(layoutForLink(readyCore().emptyLayout(), B, "background"));
  assert.deepEqual(leaf.tabs.map((t) => t.id), ["b"]);
});

test("the read view routes Ctrl-click and middle-click through onOpenLink", () => {
  const host = readFileSync(new URL("../ui/document-host.tsx", import.meta.url), "utf8");
  assert.match(host, /onAuxClickCapture=\{onReadClick\}/);
  assert.match(host, /linkOpenFor\(/);
  const screen = readFileSync(new URL("../ui/workspace-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /layoutForLink\(/);
});
