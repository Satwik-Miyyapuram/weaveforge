/**
 * The idle watch: one timer, reset by input; sends only on transitions; only
 * when the window has focus. Clock, focus and target are injected, so no real
 * sleeps.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { INPUT_EVENTS, startInputIdleWatch } from "../input-idle";

function fakeTimers() {
  let next = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return {
    timers: {
      setTimer: (fn: () => void, ms: number) => {
        const id = next++;
        pending.set(id, { fn, ms });
        return id;
      },
      clearTimer: (handle: unknown) => {
        pending.delete(handle as number);
      },
    },
    /** Runs every pending timer once, as if its delay had passed. */
    fire() {
      const due = [...pending.values()];
      pending.clear();
      for (const t of due) t.fn();
    },
    pendingCount: () => pending.size,
    lastDelay: () => [...pending.values()].at(-1)?.ms,
  };
}

function setup(focused = true) {
  const target = new EventTarget();
  const clock = fakeTimers();
  const sent: boolean[] = [];
  let hasFocus = focused;
  const stop = (afterMs?: number) =>
    startInputIdleWatch((idle) => sent.push(idle), afterMs, {
      target,
      hasFocus: () => hasFocus,
      timers: clock.timers,
    });
  const input = (type: string = "pointermove") => target.dispatchEvent(new Event(type));
  return {
    stop,
    input,
    sent,
    clock,
    setFocus: (on: boolean) => {
      hasFocus = on;
    },
  };
}

test("the timer running out while focused sends idle once, not again on repeat fires", () => {
  const s = setup();
  const stop = s.stop();
  s.clock.fire();
  s.clock.fire();
  assert.deepEqual(s.sent, [true]);
  stop();
});

test("the default delay is 30 seconds", () => {
  const s = setup();
  const stop = s.stop();
  assert.equal(s.clock.lastDelay(), 30_000);
  stop();
});

test("the first input after idle sends active once", () => {
  const s = setup();
  const stop = s.stop();
  s.clock.fire();
  s.input("keydown");
  s.input("keydown");
  assert.deepEqual(s.sent, [true, false]);
  stop();
});

test("input before the timer runs out only resets it, sending nothing", () => {
  const s = setup();
  const stop = s.stop();
  s.input("wheel");
  s.input("touchstart");
  assert.deepEqual(s.sent, []);
  assert.equal(s.clock.pendingCount(), 1, "one timer, not one per input");
  stop();
});

test("an unfocused window does not go idle, and goes idle later if it is focused then", () => {
  const s = setup(false);
  const stop = s.stop();
  s.clock.fire();
  assert.deepEqual(s.sent, []);
  s.setFocus(true);
  s.input("focus");
  s.clock.fire();
  assert.deepEqual(s.sent, [true]);
  stop();
});

test("an unfocused window holds no timer until it gets focus back", () => {
  const s = setup(false);
  const stop = s.stop();
  s.clock.fire();
  assert.equal(s.clock.pendingCount(), 0, "no timer re-armed while in the background");
  s.setFocus(true);
  s.input("focus");
  assert.equal(s.clock.pendingCount(), 1);
  stop();
});

test("stop removes the focus listener too", () => {
  const s = setup(false);
  const stop = s.stop();
  s.clock.fire();
  stop();
  s.input("focus");
  assert.equal(s.clock.pendingCount(), 0);
});

test("every input kind counts as activity", () => {
  for (const type of INPUT_EVENTS) {
    const s = setup();
    const stop = s.stop();
    s.clock.fire();
    s.input(type);
    assert.deepEqual(s.sent, [true, false], type);
    stop();
  }
});

test("stop removes the listeners and cancels the pending timer", () => {
  const s = setup();
  const stop = s.stop();
  stop();
  assert.equal(s.clock.pendingCount(), 0);
  s.input("pointerdown");
  s.clock.fire();
  assert.deepEqual(s.sent, []);
});

test("no window (server render) is a no-op with a safe stop", () => {
  const stop = startInputIdleWatch(() => assert.fail("must not send"), 1, {
    target: undefined,
    hasFocus: () => true,
  });
  assert.doesNotThrow(() => stop());
});

test("input listeners use the capture phase, so input a handler stops still counts", () => {
  const target = new EventTarget();
  const added: { type: string; capture: boolean }[] = [];
  const removed: { type: string; capture: boolean }[] = [];
  const flag = (o: unknown) => typeof o === "object" && o !== null && (o as { capture?: boolean }).capture === true;
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type, fn, o) => {
    added.push({ type, capture: flag(o) });
    add(type, fn, o);
  };
  target.removeEventListener = (type, fn, o) => {
    removed.push({ type, capture: flag(o) });
    remove(type, fn, o);
  };
  const stop = startInputIdleWatch(() => {}, 1, { target, hasFocus: () => true, timers: fakeTimers().timers });
  stop();
  for (const type of INPUT_EVENTS) {
    assert.ok(added.some((a) => a.type === type && a.capture), `${type} added in capture`);
    assert.ok(removed.some((r) => r.type === type && r.capture), `${type} removed in capture`);
  }
});
