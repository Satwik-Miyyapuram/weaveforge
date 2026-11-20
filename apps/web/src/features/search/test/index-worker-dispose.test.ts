import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceSnapshot } from "@weaveforge/core";
import { buildIndexInWorker } from "@/features/search/infrastructure/parts-1";

/*
 * The index worker holds a WASM heap of tens of MB. It is only needed while a
 * build runs, so it is terminated once no build is waiting on it (0.9.6 N6).
 */
class FakeWorker extends EventTarget {
  static made: FakeWorker[] = [];
  posted: { id: number }[] = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.made.push(this);
  }
  postMessage(message: { id: number }) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  reply(id: number) {
    const data = { type: "built", id, serialized: "{}", revision: "r", documentCount: 0, pdfPageCounts: [], annotationCount: 0 };
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
}

const snapshot = {} as WorkspaceSnapshot;

test("the worker is terminated after the last pending build settles, and made afresh for the next", async () => {
  const saved = globalThis.Worker;
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  try {
    const first = buildIndexInWorker(snapshot, null, undefined);
    const second = buildIndexInWorker(snapshot, null, undefined);
    const worker = FakeWorker.made[0]!;
    assert.equal(FakeWorker.made.length, 1);

    worker.reply(worker.posted[0]!.id);
    await first;
    assert.equal(worker.terminated, false, "a build is still running on it");

    worker.reply(worker.posted[1]!.id);
    await second;
    assert.equal(worker.terminated, true);

    const third = buildIndexInWorker(snapshot, null, undefined);
    const next = FakeWorker.made[1]!;
    assert.ok(next && next !== worker);
    next.reply(next.posted[0]!.id);
    await third;
    assert.equal(next.terminated, true);
  } finally {
    globalThis.Worker = saved;
  }
});
