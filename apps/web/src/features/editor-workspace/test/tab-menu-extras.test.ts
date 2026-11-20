/** N22: a tab's right-click menu also copies its link or path, reveals it and reopens a closed tab. */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { tabMenuItems, type TabExtraAction } from "../ui/pane-view";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

test("without an extra handler the menu is unchanged", () => {
  const ids = tabMenuItems(0, 2, () => {}).map((i) => i.id);
  assert.deepEqual(ids, ["close", "close-others", "close-right", "sep", "split-right", "split-down"]);
});

test("with an extra handler the four items follow a separator and run their action", () => {
  const ran: TabExtraAction[] = [];
  const items = tabMenuItems(0, 2, () => {}, undefined, (action) => ran.push(action));
  const ids = items.map((i) => i.id);
  assert.deepEqual(ids.slice(-5), ["sep-extra", "copy-link", "copy-path", "reveal", "reopen-closed"]);
  assert.equal(items.find((i) => i.id === "sep-extra")!.kind, "separator");
  for (const id of ["copy-link", "copy-path", "reveal", "reopen-closed"]) items.find((i) => i.id === id)!.onSelect?.();
  assert.deepEqual(ran, ["copy-link", "copy-path", "reveal", "reopen-closed"]);
  assert.deepEqual(
    items.filter((i) => ["copy-link", "copy-path", "reveal", "reopen-closed"].includes(i.id)).map((i) => i.label),
    ["Copy link", "Copy path", "Reveal in explorer", "Reopen closed tab"],
  );
});

test("the workspace screen handles each extra action", () => {
  const src = readFileSync(new URL("../ui/workspace-screen.tsx", import.meta.url), "utf8");
  assert.match(src, /onTabExtra=\{/);
  for (const action of ["copy-link", "copy-path", "reveal"]) assert.match(src, new RegExp(`"${action}"`));
  // reopen-closed is the fall-through branch of the handler, not a literal arm.
  assert.match(src, /\} else \{\s*reopenTab\(\);/);
});
