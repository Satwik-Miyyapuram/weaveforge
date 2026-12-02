/** The shared delete-with-Undo used by cards and pages (D10, D-07). */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { loadTestCore } from "@/lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

import { removeLater } from "../index";
import { toasts } from "../parts";

const settle = () => new Promise((r) => setTimeout(r, 0));

test("hides at once, runs onHidden, and deletes then reloads when the toast closes", async () => {
  const log: string[] = [];
  removeLater({
    key: "exp:1",
    message: '"Run A" deleted',
    remove: async () => void log.push("remove"),
    onHidden: () => log.push("hidden"),
    onDeleted: () => log.push("reload"),
  });
  assert.deepEqual(log, ["hidden"]);
  assert.ok(toasts.hiddenKeys().has("exp:1"));
  assert.equal(toasts.snapshot().at(-1)?.message, '"Run A" deleted');
  toasts.flush();
  await settle();
  assert.deepEqual(log, ["hidden", "remove", "reload"]);
  assert.equal(toasts.hiddenKeys().has("exp:1"), false);
});

test("Undo deletes nothing and shows the item again", async () => {
  let removed = 0;
  removeLater({ key: "exp:2", message: "x", remove: async () => void removed++ });
  toasts.undoLatest();
  toasts.flush();
  await settle();
  assert.equal(removed, 0);
  assert.equal(toasts.hiddenKeys().has("exp:2"), false);
});

test("a failed delete still reloads and says what failed", async () => {
  let reloads = 0;
  removeLater({ key: "exp:3", message: "x", remove: () => Promise.reject(new Error("offline")), onDeleted: () => void reloads++ });
  toasts.flush();
  await settle();
  assert.equal(reloads, 1);
  assert.match(toasts.snapshot().at(-1)?.message ?? "", /Could not delete: offline/);
  toasts.flush();
});

test("the key stays hidden until the reload after the delete has finished", async () => {
  // Unhiding before the list reloads shows the deleted card again for a moment,
  // and the reload then removes it: the grid jumps twice for one delete.
  let finishReload!: () => void;
  const reload = new Promise<void>((r) => (finishReload = r));
  removeLater({ key: "exp:4", message: "x", remove: async () => undefined, onDeleted: () => reload });
  toasts.flush();
  await settle();
  assert.ok(toasts.hiddenKeys().has("exp:4"), "still hidden while the list reloads");
  finishReload();
  await settle();
  assert.equal(toasts.hiddenKeys().has("exp:4"), false);
});
