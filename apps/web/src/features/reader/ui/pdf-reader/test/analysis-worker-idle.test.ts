/**
 * The analysis worker is let go once idle. It used to live for the whole
 * session after the first paper (heap 2-13 MB, plus its thread); it now ends
 * ANALYSIS_WORKER_IDLE_MS after the last request, and the next one respawns it.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import {
  ANALYSIS_WORKER_IDLE_MS,
  acquireAnalysisWorker,
  releaseAnalysisWorker,
} from "../use-document-analyzer";

let spawned: FakeWorker[] = [];
class FakeWorker {
  terminated = false;
  constructor() {
    spawned.push(this);
  }
  terminate() {
    this.terminated = true;
  }
}

function at(i: number): FakeWorker {
  const w = spawned[i];
  assert.ok(w, `worker ${i} was spawned`);
  return w;
}

const g = globalThis as { Worker?: unknown };
let realWorker: unknown;

beforeEach(() => {
  spawned = [];
  realWorker = g.Worker;
  g.Worker = FakeWorker;
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  // Drain whatever a test left idle, so the next starts with no worker.
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS);
  mock.timers.reset();
  g.Worker = realWorker;
});

test("one worker is shared, and it ends once idle for the timeout", () => {
  const a = acquireAnalysisWorker();
  const b = acquireAnalysisWorker();
  assert.equal(a, b);
  assert.equal(spawned.length, 1);
  releaseAnalysisWorker();
  releaseAnalysisWorker();
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS - 1);
  assert.equal(at(0).terminated, false);
  mock.timers.tick(1);
  assert.equal(at(0).terminated, true);
});

test("a worker still in use is never ended", () => {
  acquireAnalysisWorker();
  acquireAnalysisWorker();
  releaseAnalysisWorker();
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS * 2);
  assert.equal(at(0).terminated, false);
  releaseAnalysisWorker();
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS);
  assert.equal(at(0).terminated, true);
});

test("a request inside the idle window keeps the same worker", () => {
  acquireAnalysisWorker();
  releaseAnalysisWorker();
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS - 1);
  acquireAnalysisWorker();
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS);
  assert.equal(spawned.length, 1);
  assert.equal(at(0).terminated, false);
  releaseAnalysisWorker();
});

test("after the worker ended, the next request spawns a fresh one", () => {
  acquireAnalysisWorker();
  releaseAnalysisWorker();
  mock.timers.tick(ANALYSIS_WORKER_IDLE_MS);
  const next = acquireAnalysisWorker();
  assert.equal(spawned.length, 2);
  assert.equal(next, at(1) as unknown as Worker);
  assert.equal(at(1).terminated, false);
  releaseAnalysisWorker();
});

test("the hook holds the worker per request and lets it go when the request ends", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(fileURLToPath(new URL("../use-document-analyzer.ts", import.meta.url)), "utf8");
  assert.doesNotMatch(src, /getWorker\(/);
  // The mount pre-spawn lets go at once, so an open paper does not pin the
  // worker; each analysis holds it until it ends.
  assert.match(src, /if \(acquireAnalysisWorker\(\)\) releaseAnalysisWorker\(\);/);
  assert.doesNotMatch(src, /return releaseAnalysisWorker;/);
  assert.equal((src.match(/= acquireAnalysisWorker\(\)/g) ?? []).length, 1);
  assert.match(src, /if \(released\) return;\s+released = true;\s+releaseAnalysisWorker\(\);/);
});
