import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { openSearchPalette, takePendingOpen } from "@/components/open-search-palette";
import { AfterIdle } from "../after-idle";

/**
 * `AfterIdle` mounts its children once the browser is idle, or early when the
 * person asks for search (Ctrl/Cmd+K or the nav button) before that. Both paths
 * are covered here; the replay of that early open is in `open-search-palette.test.ts`.
 */

type IdleGlobals = {
  window?: EventTarget;
  requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

const scope = globalThis as IdleGlobals;
const hadWindow = "window" in scope;
const savedIdle = {
  request: scope.requestIdleCallback,
  cancel: scope.cancelIdleCallback,
};

function child() {
  return createElement("span", null, "palette");
}

function tree(wakeOnSearch?: boolean) {
  return <AfterIdle wakeOnSearch={wakeOnSearch}>{child()}</AfterIdle>;
}

function keydown(init: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean }) {
  return Object.assign(new Event("keydown", { cancelable: true }), {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...init,
  });
}

let target: EventTarget;

beforeEach(() => {
  target = new EventTarget();
  scope.window = target;
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  mock.timers.reset();
  if (hadWindow) scope.window = target;
  else delete scope.window;
  scope.requestIdleCallback = savedIdle.request;
  scope.cancelIdleCallback = savedIdle.cancel;
  takePendingOpen();
});

test("without requestIdleCallback, mounts children after the timeout fallback", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree());
  });
  assert.equal(renderer.toJSON(), null);
  await act(async () => mock.timers.tick(199));
  assert.equal(renderer.toJSON(), null);
  await act(async () => mock.timers.tick(1));
  assert.notEqual(renderer.toJSON(), null);
});

test("with requestIdleCallback, mounts children when the idle callback runs", async () => {
  let idle: (() => void) | undefined;
  scope.requestIdleCallback = (callback) => {
    idle = callback;
    return 7;
  };
  scope.cancelIdleCallback = () => {};
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree());
  });
  assert.equal(renderer.toJSON(), null);
  await act(async () => idle?.());
  assert.notEqual(renderer.toJSON(), null);
});

test("an unmount before idle cancels the pending idle callback", async () => {
  let cancelled: number | undefined;
  scope.requestIdleCallback = () => 7;
  scope.cancelIdleCallback = (handle) => {
    cancelled = handle;
  };
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree());
  });
  await act(async () => renderer.unmount());
  assert.equal(cancelled, 7);
});

test("Ctrl+K before idle mounts children at once and asks for a search open", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(true));
  });
  assert.equal(renderer.toJSON(), null);
  const event = keydown({ key: "k", ctrlKey: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  assert.notEqual(renderer.toJSON(), null, "mounted without waiting for idle");
  assert.equal(event.defaultPrevented, true, "the browser's own Ctrl+K is suppressed");
  assert.equal(takePendingOpen(), "search");
});

test("Cmd+K on macOS wakes the same way", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(true));
  });
  await act(async () => {
    target.dispatchEvent(keydown({ key: "K", metaKey: true }));
  });
  assert.notEqual(renderer.toJSON(), null);
});

test("Ctrl+Shift+F before idle mounts children and asks for a search open", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(true));
  });
  await act(async () => {
    target.dispatchEvent(keydown({ key: "F", ctrlKey: true, shiftKey: true }));
  });
  assert.notEqual(renderer.toJSON(), null);
  assert.equal(takePendingOpen(), "search");
});

test("Cmd+Shift+P before idle mounts children and asks for the commands mode", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(true));
  });
  await act(async () => {
    target.dispatchEvent(keydown({ key: "P", metaKey: true, shiftKey: true }));
  });
  assert.notEqual(renderer.toJSON(), null);
  assert.equal(takePendingOpen(), "commands");
});

test("the nav search button mounts children early, in search mode", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(true));
  });
  await act(async () => openSearchPalette());
  assert.notEqual(renderer.toJSON(), null);
  assert.equal(takePendingOpen(), "search");
});

test("other keys, Ctrl+Alt chords, and palette chords without wakeOnSearch do not mount early", async () => {
  delete scope.requestIdleCallback;
  let plain!: ReactTestRenderer;
  let withoutWake!: ReactTestRenderer;
  await act(async () => {
    plain = create(tree(true));
  });
  await act(async () => {
    target.dispatchEvent(keydown({ key: "k" }));
    target.dispatchEvent(keydown({ key: "p", ctrlKey: true }));
    target.dispatchEvent(keydown({ key: "k", ctrlKey: true, altKey: true }));
    target.dispatchEvent(keydown({ key: "x", ctrlKey: true, shiftKey: true }));
  });
  assert.equal(plain.toJSON(), null);
  assert.equal(takePendingOpen(), null, "no open was asked for");
  // Its listener would otherwise hear the next chord.
  await act(async () => {
    plain.unmount();
  });
  await act(async () => {
    withoutWake = create(tree());
  });
  await act(async () => {
    target.dispatchEvent(keydown({ key: "k", ctrlKey: true }));
  });
  assert.equal(withoutWake.toJSON(), null);
  assert.equal(takePendingOpen(), null);
});

test("a chord a document already handled does not wake the palette", async () => {
  delete scope.requestIdleCallback;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(true));
  });
  const handled = keydown({ key: "k", ctrlKey: true });
  handled.preventDefault();
  await act(async () => {
    target.dispatchEvent(handled);
  });
  assert.equal(renderer.toJSON(), null);
  assert.equal(takePendingOpen(), null);
});

test("after idle, a chord still asks for an open, since the palette's code may still be loading", async () => {
  delete scope.requestIdleCallback;
  await act(async () => {
    create(tree(true));
  });
  await act(async () => mock.timers.tick(200));
  const event = keydown({ key: "k", ctrlKey: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  assert.equal(event.defaultPrevented, true, "the chord is not lost before the palette listens");
  assert.equal(takePendingOpen(), "search", "the palette takes it on mount, or at once if mounted");
});
