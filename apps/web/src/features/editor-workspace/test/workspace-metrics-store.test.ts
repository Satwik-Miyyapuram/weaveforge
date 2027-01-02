import assert from "node:assert/strict";
import { test } from "node:test";
import { createMetricsStore } from "../ui/workspace-metrics-store";

const flushMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

test("subscribed keys retain text and cursor and notify listeners", async () => {
  const store = createMetricsStore();
  let notifications = 0;
  const unsub = store.subscribe("note:1", () => {
    notifications += 1;
  });

  store.set("note:1", { text: "hello world", cursor: { line: 3, col: 7 } });
  await flushMicrotasks();

  assert.equal(notifications, 1);
  assert.deepEqual(store.get("note:1"), { text: "hello world", cursor: { line: 3, col: 7 } });

  // Identical update is deduped.
  store.set("note:1", { text: "hello world", cursor: { line: 3, col: 7 } });
  assert.equal(notifications, 1);

  unsub();
});

test("unsubscribing the last listener drops text while preserving cursor", async () => {
  const store = createMetricsStore();
  const unsubA = store.subscribe("note:1", () => {});
  const unsubB = store.subscribe("note:1", () => {});

  store.set("note:1", { text: "a".repeat(1024), cursor: { line: 12, col: 4 } });

  // One subscriber (e.g. LivePreviewDocument) remains: text stays intact.
  unsubA();
  await flushMicrotasks();
  assert.equal(store.get("note:1")?.text?.length, 1024);

  // Last subscriber leaves (tab is inactive and not previewed): text is dropped, cursor stays.
  unsubB();
  await flushMicrotasks();
  assert.deepEqual(store.get("note:1"), { cursor: { line: 12, col: 4 } });
});

test("unsubscribing the last listener deletes text-only entries", async () => {
  const store = createMetricsStore();
  const unsub = store.subscribe("note:2", () => {});
  store.set("note:2", { text: "body without cursor" });

  unsub();
  await flushMicrotasks();
  assert.equal(store.get("note:2"), undefined);
});

test("synchronous resubscribe in the same tick preserves text", async () => {
  const store = createMetricsStore();
  const unsub1 = store.subscribe("note:3", () => {});
  store.set("note:3", { text: "kept across StrictMode remount", cursor: { line: 1, col: 1 } });

  unsub1();
  const unsub2 = store.subscribe("note:3", () => {});
  await flushMicrotasks();

  assert.equal(store.get("note:3")?.text, "kept across StrictMode remount");
  unsub2();
});

test("set on an unsubscribed key is readable synchronously and drops text after microtask", async () => {
  const store = createMetricsStore();
  store.set("note:hidden", { text: "remote edit while hidden", cursor: { line: 8, col: 2 } });
  assert.equal(store.get("note:hidden")?.text, "remote edit while hidden");

  await flushMicrotasks();
  assert.deepEqual(store.get("note:hidden"), { cursor: { line: 8, col: 2 } });
});

test("set before subscribe in the same flush preserves text", async () => {
  const store = createMetricsStore();
  store.set("note:new", { text: "freshly opened tab", cursor: { line: 1, col: 1 } });
  const unsub = store.subscribe("note:new", () => {});

  await flushMicrotasks();
  assert.equal(store.get("note:new")?.text, "freshly opened tab");
  unsub();
});

test("prune strips text for non-kept keys immediately while keeping cursor and kept keys", async () => {
  const store = createMetricsStore();
  const unsub1 = store.subscribe("note:1", () => {});
  const unsub2 = store.subscribe("note:2", () => {});
  let notified2 = 0;
  const unsub2b = store.subscribe("note:2", () => {
    notified2 += 1;
  });

  store.set("note:1", { text: "active body", cursor: { line: 2, col: 5 } });
  store.set("note:2", { text: "inactive body", cursor: { line: 9, col: 1 } });
  notified2 = 0;

  store.prune(new Set(["note:1"]));

  assert.deepEqual(store.get("note:1"), { text: "active body", cursor: { line: 2, col: 5 } });
  assert.deepEqual(store.get("note:2"), { cursor: { line: 9, col: 1 } });
  assert.equal(notified2, 1);

  unsub1();
  unsub2();
  unsub2b();
});

test("keepOpen removes closed keys completely including cursor", () => {
  const store = createMetricsStore();
  const unsub = store.subscribe("note:closed", () => {});
  store.set("note:closed", { text: "bye", cursor: { line: 4, col: 4 } });
  store.set("note:open", { text: "stay", cursor: { line: 1, col: 1 } });

  store.keepOpen(new Set(["note:open"]));

  assert.equal(store.get("note:closed"), undefined);
  assert.equal(store.get("note:open")?.text, "stay");
  unsub();
});
