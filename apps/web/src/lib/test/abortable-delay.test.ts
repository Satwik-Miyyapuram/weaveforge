/**
 * A delay that ends early on abort, and leaves no listener behind when the
 * timer wins (0.9.6 perf L2/L3). The three copies it replaces added an abort
 * listener per pause and never removed it, so a long index run piled them up
 * on one signal.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { abortableDelay } from "@/lib/abortable-delay";

test("the timer path removes its abort listener", async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  let live = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((...args: Parameters<typeof add>) => {
    live += 1;
    add(...args);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
    live -= 1;
    remove(...args);
  }) as typeof signal.removeEventListener;

  for (let i = 0; i < 5; i += 1) await abortableDelay(1, signal);
  assert.equal(live, 0);
});

test("abort ends the wait at once", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const wait = abortableDelay(10_000, controller.signal);
  controller.abort();
  await wait;
  assert.ok(Date.now() - started < 1_000);
});

test("an already-aborted signal does not wait", async () => {
  const controller = new AbortController();
  controller.abort();
  const started = Date.now();
  await abortableDelay(10_000, controller.signal);
  assert.ok(Date.now() - started < 1_000);
});

test("no signal is a plain delay", async () => {
  const started = Date.now();
  await abortableDelay(20);
  assert.ok(Date.now() - started >= 15);
});
