/**
 * A lasso selection leaves the SVG only while a drag carries it, so a resting
 * selection scrolls with the page instead of lagging on the worker's canvas.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { InkWorkerMessage } from "../application/capture-protocol";
import { useLiftedSelection, type LiftedSelection } from "../ui/use-lifted-selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frames: FrameRequestCallback[] = [];
globalThis.requestAnimationFrame = (callback) => frames.push(callback);
globalThis.cancelAnimationFrame = () => {};
const flushFrames = () => act(() => frames.splice(0).forEach((frame) => frame(0)));

function mount(selection: readonly number[]) {
  const sent: InkWorkerMessage[] = [];
  const sendRef = { current: (message: InkWorkerMessage) => void sent.push(message) };
  let latest!: LiftedSelection;
  const Probe = ({ ink }: { ink: unknown }) => {
    latest = useLiftedSelection({ selection, sheetInk: ink, sendRef });
    return null;
  };
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(Probe, { ink: 1 }));
  });
  return { sent, get: () => latest, setInk: (ink: unknown) => act(() => tree.update(createElement(Probe, { ink }))), tree };
}

test("a resting selection stays in the SVG; a drag hides it until the drop", () => {
  const view = mount([3, 4]);
  assert.deepEqual(view.get().hidden, []);
  act(() => view.get().lift());
  assert.deepEqual(view.get().hidden, [3, 4]);
  act(() => view.get().land(0, 0));
  assert.deepEqual(view.get().hidden, []);
  assert.deepEqual(view.sent, []);
  flushFrames();
  flushFrames();
  assert.deepEqual(view.sent, [{ type: "selection-settled" }]);
  act(() => view.tree.unmount());
});

test("a moved drop stays hidden until the worker's moved ink arrives", () => {
  const view = mount([1]);
  act(() => view.get().lift());
  act(() => view.get().land(10, 0));
  assert.deepEqual(view.get().hidden, [1]);
  view.setInk(2);
  assert.deepEqual(view.get().hidden, []);
  flushFrames();
  flushFrames();
  assert.deepEqual(view.sent, [{ type: "selection-settled" }]);
  act(() => view.tree.unmount());
});
