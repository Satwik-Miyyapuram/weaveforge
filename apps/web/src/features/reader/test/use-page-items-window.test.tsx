/**
 * Pages the items window lets go are cleaned up in pdf.js (P3), except a page
 * the renderer still holds: the proxy is shared, so cleaning it would drop
 * what the painted page still uses.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { usePageItemsWindow } from "../ui/pdf-reader/use-page-items-window";
import type { PdfDocument } from "../ui/pdf-reader/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakePdf() {
  const cleaned: number[] = [];
  const proxies = new Map<number, unknown>();
  const getPage = async (n: number) => {
    let proxy = proxies.get(n);
    if (!proxy) {
      proxy = {
        getTextContent: async () => ({ items: [{ str: `page ${n}`, transform: [10, 0, 0, 10, 72, 700] }], styles: {} }),
        cleanup: () => {
          cleaned.push(n);
          return true;
        },
      };
      proxies.set(n, proxy);
    }
    return proxy;
  };
  return { pdf: { numPages: 200, getPage } as unknown as PdfDocument, cleaned };
}

test("pages the window drops are cleaned up, but not one the renderer holds", async () => {
  const { pdf, cleaned } = fakePdf();
  const rendererHolds = (n: number) => n === 2;
  function Probe({ first, last }: { first: number; last: number }) {
    usePageItemsWindow(pdf, first, last, rendererHolds);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(Probe, { first: 1, last: 3 }));
    await tick();
  });
  assert.deepEqual(cleaned, []);
  await act(async () => {
    root.update(createElement(Probe, { first: 5, last: 7 }));
    await tick();
  });
  assert.deepEqual([...cleaned].sort((a, b) => a - b), [1, 3]);
  await act(async () => {
    root.unmount();
    await tick();
  });
  assert.deepEqual([...cleaned].sort((a, b) => a - b), [1, 3, 5, 6, 7]);
});
