/**
 * Menus close when the pointer goes down outside them, even on a surface that
 * cancels the pointer's default (the ink and PDF pen canvases do, and that
 * suppresses the `mousedown` these hooks used to wait for).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, useRef } from "react";
import { act, create } from "react-test-renderer";

import { registerMenuFlyout, useDismissOnOutside } from "../use-dismiss-on-outside";
import { ScreenActiveContext } from "../use-screen-active";
import { useBarMenu } from "../../../features/ink/ui/ink-bar-menus";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Listener = (event: unknown) => void;
type Entry = { type: string; fn: Listener; capture: boolean };
const listeners: Entry[] = [];
const isCapture = (options: unknown) =>
  options === true || (typeof options === "object" && options !== null && (options as { capture?: boolean }).capture === true);
(globalThis as { document?: unknown }).document = {
  addEventListener(type: string, fn: Listener, options?: unknown) {
    listeners.push({ type, fn, capture: isCapture(options) });
  },
  removeEventListener(type: string, fn: Listener, options?: unknown) {
    const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === isCapture(options));
    if (i >= 0) listeners.splice(i, 1);
  },
};

const insideNode = {};
const outsideNode = {};
const inside = { contains: (node: unknown) => node === insideNode } as unknown as HTMLElement;

function fire(type: string, target: unknown) {
  for (const l of listeners.filter((entry) => entry.type === type)) l.fn({ target, key: "", stopPropagation() {} });
}

test("useDismissOnOutside listens for pointerdown in the capture phase", () => {
  listeners.length = 0;
  let dismissed = 0;
  function Probe() {
    const ref = useRef<HTMLElement | null>(inside);
    useDismissOnOutside(true, () => void dismissed++, ref);
    return null;
  }
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(Probe));
  });
  const down = listeners.find((l) => l.type === "pointerdown");
  assert.ok(down, "pointerdown listener installed");
  assert.equal(down.capture, true);
  assert.equal(listeners.some((l) => l.type === "mousedown"), false);

  fire("pointerdown", insideNode);
  assert.equal(dismissed, 0, "a press inside keeps it open");
  fire("pointerdown", { closest: (sel: string) => (sel === "[data-menu-flyout]" ? {} : null) });
  assert.equal(dismissed, 0, "a press inside a portalled submenu flyout keeps it open");
  fire("pointerdown", { parentElement: { closest: (sel: string) => (sel === "[data-menu-flyout]" ? {} : null) } });
  assert.equal(dismissed, 0, "a press on a text node inside a portalled submenu flyout keeps it open");
  fire("pointerdown", outsideNode);
  assert.equal(dismissed, 1, "a press outside closes it");

  act(() => r.unmount());
  assert.equal(listeners.some((l) => l.type === "pointerdown"), false, "listener removed on unmount");
});

test("useDismissOnOutside installs nothing while closed", () => {
  listeners.length = 0;
  function Probe() {
    const ref = useRef<HTMLElement | null>(inside);
    useDismissOnOutside(false, () => {}, ref);
    return null;
  }
  act(() => {
    create(createElement(Probe));
  });
  assert.equal(listeners.length, 0);
});

test("useBarMenu closes on a capture-phase pointerdown outside", () => {
  listeners.length = 0;
  let menu!: ReturnType<typeof useBarMenu>;
  function Probe() {
    menu = useBarMenu();
    return null;
  }
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(Probe));
  });
  act(() => menu.setOpen(true));
  const down = listeners.find((l) => l.type === "pointerdown");
  assert.ok(down, "pointerdown listener installed");
  assert.equal(down.capture, true);
  act(() => fire("pointerdown", outsideNode));
  assert.equal(menu.open, false);
  assert.equal(listeners.some((l) => l.type === "pointerdown"), false, "removed once closed");
  act(() => r.unmount());
});

test("Escape closes an owned SubmenuFlyout before dismissing its parent menu, and flyout exemption is scoped to its owner", () => {
  listeners.length = 0;
  let parentADismissed = 0;
  let parentBDismissed = 0;
  let flyoutClosed = 0;

  const anchorA = {} as unknown as HTMLElement;
  const panelA = { contains: (node: unknown) => node === anchorA } as unknown as HTMLElement;
  const panelB = { contains: () => false } as unknown as HTMLElement;
  const flyoutA = {} as unknown as Element;
  const unregister = registerMenuFlyout(flyoutA, anchorA, () => {
    flyoutClosed += 1;
    unregister();
  });

  function Probe() {
    const refA = useRef<HTMLElement | null>(panelA);
    const refB = useRef<HTMLElement | null>(panelB);
    useDismissOnOutside(true, () => void (parentADismissed += 1), refA);
    useDismissOnOutside(true, () => void (parentBDismissed += 1), refB);
    return null;
  }
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(Probe));
  });

  // Pointerdown inside flyoutA keeps panelA open, but dismisses unrelated panelB.
  fire("pointerdown", { closest: (sel: string) => (sel === "[data-menu-flyout]" ? flyoutA : null) });
  assert.equal(parentADismissed, 0, "owner menu stays open");
  assert.equal(parentBDismissed, 1, "unrelated popover is dismissed by click inside another menu's flyout");

  // First Escape closes flyoutA without dismissing parentA.
  const keyListeners = listeners.filter((l) => l.type === "keydown");
  const ev = { key: "Escape", preventDefault() {}, stopPropagation() {} };
  keyListeners[0]?.fn(ev);
  assert.equal(flyoutClosed, 1, "owned submenu flyout closes on first Escape");
  assert.equal(parentADismissed, 0, "parent menu stays open on first Escape");

  // Second Escape now dismisses parentA.
  keyListeners[0]?.fn(ev);
  assert.equal(parentADismissed, 1, "parent menu dismisses on second Escape");

  act(() => r.unmount());
});

test("Escape falls through to parent popover when an owned flyout has no onClose handler", () => {
  listeners.length = 0;
  let parentDismissed = 0;
  const anchor = {} as unknown as HTMLElement;
  const panel = { contains: (node: unknown) => node === anchor } as unknown as HTMLElement;
  const flyout = {} as unknown as Element;
  const unregister = registerMenuFlyout(flyout, anchor, undefined);

  function Probe() {
    const ref = useRef<HTMLElement | null>(panel);
    useDismissOnOutside(true, () => void (parentDismissed += 1), ref);
    return null;
  }
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(Probe));
  });

  const keyListener = listeners.find((l) => l.type === "keydown");
  keyListener?.fn({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(parentDismissed, 1, "parent dismisses instead of deadlocking when flyout has no onClose");

  unregister();
  act(() => r.unmount());
});

test("useDismissOnOutside closes open overlays when their keep-alive screen hides", () => {
  listeners.length = 0;
  let dismissed = 0;
  function Probe() {
    const ref = useRef<HTMLElement | null>(inside);
    useDismissOnOutside(true, () => void (dismissed += 1), ref);
    return null;
  }
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(ScreenActiveContext.Provider, { value: true }, createElement(Probe)));
  });
  assert.equal(dismissed, 0);
  assert.equal(listeners.length, 2, "listeners active while screen is visible");

  act(() => {
    r.update(createElement(ScreenActiveContext.Provider, { value: false }, createElement(Probe)));
  });
  assert.equal(dismissed, 1, "hiding the screen dismisses open portaled overlays");
  assert.equal(listeners.length, 0, "document listeners detached while hidden");

  act(() => r.unmount());
});
