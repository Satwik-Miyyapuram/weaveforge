import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createToolbarTarget } from "../toolbar-target";

test("the host sets where the IDE's top bar goes, and listeners hear each change once", () => {
  const target = createToolbarTarget();
  const el = {} as HTMLElement;
  let calls = 0;
  const off = target.subscribe(() => calls++);
  assert.equal(target.get(), null);
  target.set(el);
  assert.equal(target.get(), el);
  target.set(el);
  assert.equal(calls, 1, "the same target again is not a change");
  target.set(null);
  assert.equal(calls, 2);
  off();
  target.set(el);
  assert.equal(calls, 2, "unsubscribed");
});

test("each open IDE has its own target, so two editors never share one toolbar row", () => {
  const a = createToolbarTarget();
  const b = createToolbarTarget();
  let heardByB = 0;
  b.subscribe(() => heardByB++);
  const bar = {} as HTMLElement;
  a.set(bar);
  assert.equal(b.get(), null);
  assert.equal(heardByB, 0);
  a.set(null);
  assert.equal(heardByB, 0, "one IDE leaving its row does not move the other's bar");
});

test("the Toolbar override portals into its own IDE's target and shows nothing without one", () => {
  const src = readFileSync(new URL("../overrides/frontend/js/features/ide-react/components/toolbar/toolbar.tsx", import.meta.url), "utf8");
  assert.match(src, /useToolbarTarget\(\)/);
  assert.match(src, /target \? createPortal\(<ToolbarBar \/>, target\) : null/);
  const mount = readFileSync(new URL("../mount.tsx", import.meta.url), "utf8");
  assert.match(mount, /<ToolbarTargetContext\.Provider value=\{toolbar\}>/);
});
