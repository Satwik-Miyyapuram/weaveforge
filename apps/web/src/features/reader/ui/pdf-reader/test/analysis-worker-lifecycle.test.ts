/**
 * The analysis worker loads the wasm core into its own heap. It was spawned on
 * the first reader and never stopped, so that heap stayed for the rest of the
 * session, on every other screen. It now lives while a reader holds it.
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { acquireAnalysisWorker, releaseAnalysisWorker } from "../use-document-analyzer";

const spawned: FakeWorker[] = [];
class FakeWorker {
  terminated = false;
  constructor() {
    spawned.push(this);
  }
  terminate() {
    this.terminated = true;
  }
}
(globalThis as { Worker?: unknown }).Worker = FakeWorker;

afterEach(() => {
  spawned.length = 0;
});

test("the last reader to let go stops the worker", () => {
  const a = acquireAnalysisWorker();
  const b = acquireAnalysisWorker();
  assert.equal(spawned.length, 1);
  assert.equal(a, b);
  releaseAnalysisWorker();
  assert.equal(spawned[0]!.terminated, false);
  releaseAnalysisWorker();
  assert.equal(spawned[0]!.terminated, true);
});

test("a reader opened after that gets a fresh worker", () => {
  acquireAnalysisWorker();
  releaseAnalysisWorker();
  acquireAnalysisWorker();
  assert.equal(spawned.length, 2);
  assert.equal(spawned[1]!.terminated, false);
  releaseAnalysisWorker();
});

test("an extra release does nothing", () => {
  releaseAnalysisWorker();
  acquireAnalysisWorker();
  assert.equal(spawned[0]!.terminated, false);
  releaseAnalysisWorker();
  assert.equal(spawned[0]!.terminated, true);
});
