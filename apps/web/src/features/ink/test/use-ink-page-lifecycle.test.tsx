/**
 * The page the worker is told to load: a reload of the same page (an outside
 * edit moved its strokes) hands the worker the newly placed chunk, while a
 * render that changes nothing does not reload and drop unsaved strokes.
 */
import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, useLayoutEffect } from "react";
import { act, create } from "react-test-renderer";

import type { InkWorkerMessage } from "../application/capture-protocol";
import type { InkStoredPage } from "../application/parts-1";
import { useInkPageLifecycle } from "../ui/use-ink-page-lifecycle";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

before(loadTestCore);

const mounted: ReturnType<typeof create>[] = [];
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

function mount(extra: { boardSize?: number } = {}) {
  const sent: InkWorkerMessage[] = [];
  const pagesRef: { current: InkStoredPage[] | null } = { current: [{ chunk: new Uint8Array([1]) } as InkStoredPage] };
  const deps = {
    send: (m: InkWorkerMessage) => void sent.push(m),
    fetchBlob: async () => new Blob(),
    noteBody: () => "",
    pagesRef,
    metaRef: { current: typedCore().defaultInkNoteMeta() },
    textPagesRef: { current: [""] },
    setStrokes: () => {},
    setSelection: () => {},
    setBackgroundPath: () => {},
    setFigures: () => {},
    setFigureControls: () => {},
    requestModel: () => new Promise<never>(() => {}),
    recognitionReset: () => {},
    recognitionOnModelLoaded: () => {},
  };
  function Probe({ reload }: { reload: number }) {
    useInkPageLifecycle({ ...deps, ...extra, pageIndex: 0, pageCount: 1, reload });
    return null;
  }
  let root: ReturnType<typeof create>;
  act(() => void mounted.push((root = create(createElement(Probe, { reload: 0 })))));
  const loads = () => sent.filter((m) => m.type === "load-page") as Extract<InkWorkerMessage, { type: "load-page" }>[];
  return { loads, pagesRef, render: (reload: number) => act(() => root.update(createElement(Probe, { reload }))) };
}

test("a reload of the same page hands the worker the newly placed chunk", () => {
  const { loads, pagesRef, render } = mount();
  assert.equal(loads().length, 1);
  const moved = new Uint8Array([2]);
  pagesRef.current = [{ chunk: moved } as InkStoredPage];
  render(1);
  assert.equal(loads().length, 2);
  assert.equal(loads()[1]!.chunk, moved);
});

test("a render with the same reload count does not load the page again", () => {
  const { loads, render } = mount();
  render(0);
  assert.equal(loads().length, 1);
});

test("a page change hands over its figures before paint, not a frame after the sheet moved", () => {
  // The rail moves the live sheet to the new slot in a layout effect; figures
  // set in a passive effect painted the old page's figures there for a frame.
  let figureSets = 0;
  const atLayout: number[] = [];
  const deps = {
    send: () => {},
    fetchBlob: async () => new Blob(),
    noteBody: () => "",
    pagesRef: { current: [{ chunk: new Uint8Array([1]) } as InkStoredPage, { chunk: new Uint8Array([2]) } as InkStoredPage] },
    metaRef: { current: typedCore().defaultInkNoteMeta() },
    textPagesRef: { current: ["", ""] },
    setStrokes: () => {},
    setSelection: () => {},
    setBackgroundPath: () => {},
    setFigures: () => void figureSets++,
    setFigureControls: () => {},
    requestModel: () => new Promise<never>(() => {}),
    recognitionReset: () => {},
    recognitionOnModelLoaded: () => {},
  };
  function Probe({ pageIndex }: { pageIndex: number }) {
    useInkPageLifecycle({ ...deps, pageIndex, pageCount: 2, reload: 0 });
    useLayoutEffect(() => void atLayout.push(figureSets), [pageIndex]);
    return null;
  }
  let root: ReturnType<typeof create>;
  act(() => void mounted.push((root = create(createElement(Probe, { pageIndex: 0 })))));
  act(() => root.update(createElement(Probe, { pageIndex: 1 })));
  assert.deepEqual(atLayout, [1, 2]);
});

test("a board hands the worker its square size with the chunk; a page does not", () => {
  assert.equal(mount().loads()[0]!.size, undefined);
  assert.deepEqual(mount({ boardSize: 32767 }).loads()[0]!.size, { width: 32767, height: 32767 });
});
