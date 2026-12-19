/**
 * The outline guessed from the text runs is built in the analysis worker the
 * reader holds, so its wasm pass stays off the main thread. Without a held
 * worker, or when the worker fails, it is built here as before.
 */
import { afterEach, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { OutlineTextItem } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

import { ANALYSIS_WORKER_IDLE_MS, acquireAnalysisWorker, outlineOffThread, releaseAnalysisWorker } from "../use-document-analyzer";

type Listener = (event: { data: unknown }) => void;
const spawned: FakeWorker[] = [];
class FakeWorker {
  posted: unknown[] = [];
  listeners = new Map<string, Set<Listener>>();
  constructor() {
    spawned.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  postMessage(message: unknown) {
    this.posted.push(message);
  }
  emit(type: string, data: unknown) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ data });
  }
  terminate() {}
}
(globalThis as { Worker?: unknown }).Worker = FakeWorker;

before(async () => {
  await loadTestCore();
});

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  // Let the idle worker end, so the next test starts with none.
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS);
  mock.timers.reset();
  spawned.length = 0;
});

const pages: OutlineTextItem[][] = [
  [
    { str: "1 Introduction", fontSize: 14, x: 72, y: 700, page: 1 },
    { str: "Body text here.", fontSize: 10, x: 72, y: 680, page: 1 },
  ],
];

test("without a held worker the outline is built here", async () => {
  assert.deepEqual(await outlineOffThread(pages), readyCore().outlineFromText(pages));
  assert.equal(spawned.length, 0);
});

test("with a held worker the outline comes back from it", async () => {
  acquireAnalysisWorker();
  const worker = spawned[0]!;
  const pending = outlineOffThread(pages);
  const request = worker.posted[0] as { id: number; kind: string; pages: unknown };
  assert.equal(request.kind, "outline");
  assert.equal(request.pages, pages);
  const outline = [{ title: "From the worker", page: 1, level: 0 }];
  worker.emit("message", { id: request.id + 1, type: "outline", outline: [] });
  worker.emit("message", { id: request.id, type: "outline", outline });
  assert.deepEqual(await pending, outline);
  assert.equal(worker.listeners.get("message")!.size, 0);
  releaseAnalysisWorker();
});

test("an outline request holds the worker past its idle timeout", async () => {
  acquireAnalysisWorker();
  releaseAnalysisWorker();
  const worker = spawned[0]!;
  let ended = false;
  worker.terminate = () => {
    ended = true;
  };
  const pending = outlineOffThread(pages);
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS * 2);
  assert.equal(ended, false);
  const request = worker.posted[0] as { id: number };
  worker.emit("message", { id: request.id, type: "outline", outline: [] });
  await pending;
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS);
  assert.equal(ended, true);
});

test("a worker error builds the outline here", async () => {
  acquireAnalysisWorker();
  const worker = spawned[0]!;
  const pending = outlineOffThread(pages);
  const request = worker.posted[0] as { id: number };
  worker.emit("message", { id: request.id, type: "error", message: "boom" });
  assert.deepEqual(await pending, readyCore().outlineFromText(pages));
  releaseAnalysisWorker();
});
