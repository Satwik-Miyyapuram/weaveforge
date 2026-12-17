import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, useCallback, useRef } from "react";
import { act, create } from "react-test-renderer";
import { usePdfPageWindow } from "../use-pdf-page-window";

function Probe(props: {
  pdf: unknown;
  numPages: number;
  evicted: number[];
  canvasEvicted?: number[];
  released?: boolean;
  renderCalls?: number[];
  root?: HTMLElement;
  renderPage?: (n: number) => Promise<void>;
}) {
  const rootRef = useRef<HTMLElement>(props.root ?? ({} as HTMLElement));
  // Stable, as the reader's own evict callbacks are.
  const propsRef = useRef(props);
  propsRef.current = props;
  const evictPage = useCallback((n: number) => propsRef.current.evicted.push(n), []);
  const evictCanvas = useCallback((n: number) => propsRef.current.canvasEvicted?.push(n), []);
  usePdfPageWindow({
    rootRef,
    pdf: props.pdf,
    numPages: props.numPages,
    released: props.released ?? true,
    renderPage:
      props.renderPage ??
      (async (n) => {
        props.renderCalls?.push(n);
      }),
    evictPage,
    evictCanvas,
    onVisibleChange: () => {},
  });
  return null;
}

test("a released reader frees every page, observing nothing", async () => {
  const evicted: number[] = [];
  const pdf = {};
  // No IntersectionObserver in node: the released path must not construct one.
  await act(async () => {
    create(createElement(Probe, { pdf, numPages: 3, evicted }));
  });
  assert.deepEqual(evicted, [1, 2, 3]);
});

test("pages one past the window keep their text layer but drop their canvas", async () => {
  const evicted: number[] = [];
  const canvasEvicted: number[] = [];
  const observerCallbacks: Array<(entries: unknown[]) => void> = [];
  class FakeIntersectionObserver {
    constructor(cb: (entries: unknown[]) => void) {
      observerCallbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  }
  const previous = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;
  try {
    const root = {
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    } as unknown as HTMLElement;
    const pdf = {};
    await act(async () => {
      create(createElement(Probe, { pdf, numPages: 10, evicted, canvasEvicted, root, released: false }));
    });
    await act(async () => {
      observerCallbacks[0]!([
        { target: { dataset: { page: "5" } }, isIntersecting: true, boundingClientRect: { top: 0, bottom: 10 } },
      ]);
    });
    // Beyond three pages: everything goes. Two or three away: only the bitmap.
    assert.deepEqual(evicted, [1, 9, 10]);
    assert.deepEqual(canvasEvicted, [2, 3, 7, 8]);
  } finally {
    globalThis.IntersectionObserver = previous;
  }
});

test("a zoom repaints the pages in the window without observing every page again", async () => {
  const observed: unknown[] = [];
  const observerCallbacks: Array<(entries: unknown[]) => void> = [];
  class FakeIntersectionObserver {
    constructor(cb: (entries: unknown[]) => void) {
      observerCallbacks.push(cb);
    }
    observe(el: unknown) {
      observed.push(el);
    }
    disconnect() {}
  }
  const previous = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;
  try {
    const pages = Array.from({ length: 10 }, (_, i) => ({
      dataset: { page: String(i + 1) },
      getBoundingClientRect: () => ({ top: (i - 4) * 100, bottom: (i - 3) * 100 }),
    }));
    const root = {
      querySelectorAll: () => pages,
      querySelector: (selector: string) => pages.find((p) => selector === `[data-page="${p.dataset.page}"]`) ?? null,
      getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    } as unknown as HTMLElement;
    const pdf = {};
    const calls: string[] = [];
    const at = (zoom: string) => async (n: number) => {
      calls.push(`${zoom}:${n}`);
    };
    const props = { pdf, numPages: 10, evicted: [], root, released: false };
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(Probe, { ...props, renderPage: at("1x") }));
    });
    await act(async () => {
      observerCallbacks[0]!([
        { target: pages[3], isIntersecting: true, boundingClientRect: { top: -100, bottom: 0 } },
        { target: pages[4], isIntersecting: true, boundingClientRect: { top: 0, bottom: 100 } },
        { target: pages[5], isIntersecting: true, boundingClientRect: { top: 100, bottom: 200 } },
      ]);
    });
    const observers = observerCallbacks.length;
    const observations = observed.length;
    calls.length = 0;
    await act(async () => {
      renderer.update(createElement(Probe, { ...props, renderPage: at("2x") }));
    });
    assert.equal(observerCallbacks.length, observers, "no new observers");
    assert.equal(observed.length, observations, "no page observed again");
    // The page in view first, then its neighbours.
    assert.deepEqual(calls, ["2x:5", "2x:4", "2x:6"]);
  } finally {
    globalThis.IntersectionObserver = previous;
  }
});
