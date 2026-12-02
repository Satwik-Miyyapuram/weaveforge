/**
 * The ink pane is measured before the first paint, so a note never opens at
 * the unfitted A4 size and then snaps to the pane (the "enlarged flash").
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, useLayoutEffect, useRef } from "react";
import { act, create } from "react-test-renderer";

import { useMeasuredPane } from "../ui/use-ink-layout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};

test("the pane is measured before the first paint", async () => {
  const widths: number[] = [];
  const views: { width: number; height: number }[] = [];
  let measuredBeforePaint = -1;
  function Pane() {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    useMeasuredPane(scrollRef, (width) => widths.push(width), (next) => views.push(next({ width: 0, height: 0 })));
    return createElement("div", { ref: scrollRef });
  }
  // A parent's layout effect runs after its children's and before any passive
  // effect, which is the last moment before the browser paints.
  function Probe() {
    useLayoutEffect(() => {
      measuredBeforePaint = widths.length;
    }, []);
    return createElement(Pane);
  }
  await act(async () => {
    create(createElement(Probe), { createNodeMock: () => ({ clientWidth: 600, clientHeight: 400 }) });
  });
  assert.equal(measuredBeforePaint, 1);
  assert.deepEqual(widths, [600]);
  assert.deepEqual(views, [{ width: 600, height: 400 }]);
});
