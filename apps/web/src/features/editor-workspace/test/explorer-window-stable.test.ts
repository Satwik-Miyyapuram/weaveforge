/**
 * The explorer re-measures its rows after every render. A measure that finds
 * the same view must not queue a state update: the panel re-renders on every
 * workspace change, and an update queued from each of those layout effects
 * counted towards React's nested-update limit until the app died with
 * "Maximum update depth exceeded" (React #185) on open.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderHook } from "@/lib/test/react-harness";
import { useExplorerWindow } from "../ui/use-explorer-window";

const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;

function fakeBody() {
  const list = { dataset: { sectionRows: "files" }, scrollTop: 0, getBoundingClientRect: () => rect(0, 2000) };
  return {
    getBoundingClientRect: () => rect(0, 600),
    querySelectorAll: () => [list],
  } as unknown as HTMLDivElement;
}

test("a re-render whose measure finds the same view renders once", async () => {
  let renders = 0;
  const h = await renderHook(() => {
    renders += 1;
    return useExplorerWindow({ current: null });
  }, undefined);
  h.current.bodyRef.current = fakeBody();
  await h.rerender(undefined);
  assert.ok(h.current.views?.files, "the view is measured");
  const views = h.current.views;
  for (let i = 0; i < 5; i += 1) {
    const before = renders;
    await h.rerender(undefined);
    assert.equal(renders - before, 1, "no update is queued for an unchanged view");
  }
  assert.equal(h.current.views, views, "the same view object is kept");
});
