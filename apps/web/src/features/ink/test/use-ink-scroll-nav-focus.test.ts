/**
 * Page keys and Space pan act on one ink view only: the one last pressed or
 * focused (or, before any press, the one mounted last). Two views on show at
 * once, as in a split, must not both scroll on one PgDn.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { createElement } from "react";

import { renderHook } from "@/lib/test/react-harness";
import { ScreenActiveContext } from "@/lib/hooks/use-screen-active";
import { useInkScrollNav } from "../ui/use-ink-scroll-nav";

type Listener = (event: unknown) => void;
const g = globalThis as { window?: unknown };
let windowListeners: { type: string; fn: Listener }[] = [];
let savedWindow: unknown;

beforeEach(() => {
  windowListeners = [];
  savedWindow = g.window;
  g.window = {
    addEventListener: (type: string, fn: Listener) => void windowListeners.push({ type, fn }),
    removeEventListener: (type: string, fn: Listener) => {
      windowListeners = windowListeners.filter((l) => l.type !== type || l.fn !== fn);
    },
  };
});

afterEach(() => {
  g.window = savedWindow;
});

function scroller(name: string) {
  const listeners: { type: string; fn: Listener }[] = [];
  const scrolled: number[] = [];
  return {
    name,
    tagName: "DIV",
    isContentEditable: false,
    scrollTop: 0,
    scrollLeft: 0,
    clientHeight: 500,
    scrollHeight: 5000,
    scrollWidth: 800,
    style: { cursor: "" },
    scrolled,
    scrollTo: (options: { top: number }) => void scrolled.push(options.top),
    addEventListener: (type: string, fn: Listener) => void listeners.push({ type, fn }),
    removeEventListener: (type: string, fn: Listener) => {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) listeners.splice(at, 1);
    },
    fire(type: string, event: Record<string, unknown>) {
      for (const l of listeners.filter((x) => x.type === type)) l.fn(event);
    },
  };
}

function press(key: string, code = "") {
  const event = {
    key,
    code,
    target: { tagName: "BODY", isContentEditable: false },
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    preventDefault: () => {},
  };
  for (const l of windowListeners.filter((x) => x.type === "keydown")) l.fn(event);
}

const pointerDown = { button: 0, pointerType: "mouse", pointerId: 1, clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} };

async function mount(element: ReturnType<typeof scroller>, screen = { active: true }) {
  const ref = { current: element as unknown as HTMLDivElement };
  return renderHook(() => useInkScrollNav(ref, () => {}), undefined, {
    wrapper: (children) => createElement(ScreenActiveContext.Provider, { value: screen.active }, children),
  });
}

test("with two views mounted, PgDn scrolls only the one mounted last", async () => {
  const a = scroller("a");
  const b = scroller("b");
  const ha = await mount(a);
  const hb = await mount(b);
  press("PageDown");
  assert.equal(a.scrolled.length, 0);
  assert.equal(b.scrolled.length, 1);
  await hb.unmount();
  await ha.unmount();
});

test("pressing in a view, or focusing it, makes PgDn scroll that one only", async () => {
  const a = scroller("a");
  const b = scroller("b");
  const ha = await mount(a);
  const hb = await mount(b);
  a.fire("pointerdown", pointerDown);
  press("PageDown");
  assert.deepEqual([a.scrolled.length, b.scrolled.length], [1, 0]);
  b.fire("focusin", {});
  press("End");
  assert.deepEqual([a.scrolled.length, b.scrolled.length], [1, 1]);
  await hb.unmount();
  await ha.unmount();
});

test("when the active view goes away, the other one takes the keys", async () => {
  const a = scroller("a");
  const b = scroller("b");
  const ha = await mount(a);
  const hb = await mount(b);
  await hb.unmount();
  press("PageDown");
  assert.equal(a.scrolled.length, 1);
  assert.equal(b.scrolled.length, 0);
  await ha.unmount();
});

test("Space arms the pan on the active view only", async () => {
  const a = scroller("a");
  const b = scroller("b");
  const ha = await mount(a);
  const hb = await mount(b);
  press(" ", "Space");
  assert.equal(a.style.cursor, "");
  assert.equal(b.style.cursor, "grab");
  await hb.unmount();
  await ha.unmount();
});

test("a screen coming back on show takes the keys from a view mounted on another", async () => {
  const a = scroller("a");
  const b = scroller("b");
  const screenA = { active: true };
  const screenB = { active: true };
  const ha = await mount(a, screenA);
  screenA.active = false;
  await ha.rerender(undefined);
  const hb = await mount(b, screenB);
  screenB.active = false;
  await hb.rerender(undefined);
  screenA.active = true;
  await ha.rerender(undefined);
  press("PageDown");
  assert.deepEqual([a.scrolled.length, b.scrolled.length], [1, 0]);
  await hb.unmount();
  await ha.unmount();
});
