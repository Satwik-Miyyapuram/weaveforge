/**
 * The index worker loads the wasm core and holds the built index in its own
 * heap. It was spawned for the first build and never stopped, so that heap
 * stayed for the rest of the session. It now stops once no build is waiting.
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { buildIndexInWorker } from "../infrastructure/parts-1";

type Listener = (event: { data: unknown }) => void;

const spawned: FakeWorker[] = [];
class FakeWorker {
  terminated = false;
  posted: { id: number }[] = [];
  private listeners: Listener[] = [];
  constructor() {
    spawned.push(this);
  }
  addEventListener(type: string, listener: Listener) {
    if (type === "message") this.listeners.push(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    if (type === "message") this.listeners = this.listeners.filter((l) => l !== listener);
  }
  postMessage(message: { id: number }) {
    this.posted.push(message);
  }
  reply(id: number) {
    const data = { id, type: "done", serialized: "", revision: "", documentCount: 0, pdfPageCounts: [], annotationCount: 0 };
    for (const listener of [...this.listeners]) listener({ data });
  }
  terminate() {
    this.terminated = true;
  }
}
(globalThis as { Worker?: unknown }).Worker = FakeWorker;

const snapshot = {} as Parameters<typeof buildIndexInWorker>[0];

afterEach(() => {
  spawned.length = 0;
});

test("the worker stops once its build is done", async () => {
  const build = buildIndexInWorker(snapshot, null, undefined);
  const worker = spawned[0]!;
  worker.reply(worker.posted[0]!.id);
  await build;
  assert.equal(worker.terminated, true);
});

test("it waits for every build in flight", async () => {
  const first = buildIndexInWorker(snapshot, null, undefined);
  const second = buildIndexInWorker(snapshot, null, undefined);
  assert.equal(spawned.length, 1);
  const worker = spawned[0]!;
  worker.reply(worker.posted[0]!.id);
  await first;
  assert.equal(worker.terminated, false);
  worker.reply(worker.posted[1]!.id);
  await second;
  assert.equal(worker.terminated, true);
});

test("the next build gets a fresh worker", async () => {
  const build = buildIndexInWorker(snapshot, null, undefined);
  spawned[0]!.reply(spawned[0]!.posted[0]!.id);
  await build;
  const next = buildIndexInWorker(snapshot, null, undefined);
  assert.equal(spawned.length, 2);
  spawned[1]!.reply(spawned[1]!.posted[0]!.id);
  await next;
});
