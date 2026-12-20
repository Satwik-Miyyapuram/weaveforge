/**
 * A kept-but-hidden graph sizes its canvases to 0×0 so the browser frees their
 * pixel buffers (measured ~22 MB of GPU memory); shown again, it gets its size back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { useGraphCanvasSize } from "../ui/use-graph-canvas-size";
import { ScreenActiveContext } from "@/lib/hooks/use-screen-active";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("a hidden graph has a 0×0 canvas and gets its size back when shown", async () => {
  const sizes: { width: number; height: number }[] = [];
  const wrapRef = { current: null };
  function Probe() {
    sizes.push(useGraphCanvasSize(wrapRef, true));
    return null;
  }
  const at = (active: boolean) => createElement(ScreenActiveContext.Provider, { value: active }, createElement(Probe));
  let r!: ReactTestRenderer;
  await act(async () => { r = create(at(true)); });
  const shown = sizes.at(-1)!;
  assert.ok(shown.width > 0 && shown.height > 0, "a shown graph has a real size");

  await act(async () => { r.update(at(false)); });
  assert.deepEqual(sizes.at(-1), { width: 0, height: 0 }, "hidden: no pixel buffer");

  await act(async () => { r.update(at(true)); });
  assert.deepEqual(sizes.at(-1), shown, "shown again: same size as before");
  await act(async () => { r.unmount(); });
});
