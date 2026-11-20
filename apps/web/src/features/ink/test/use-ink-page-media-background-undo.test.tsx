/**
 * Taking a page's image off says so, with an Undo that puts it back (I8):
 * the text layer names the image again and the chunk header mirrors it.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create } from "react-test-renderer";

import { loadTestCore } from "@/lib/test/load-test-core";
import { typedCore } from "@/lib/rust-core";
import { toasts } from "@/lib/toast/parts";

before(loadTestCore);
import { useInkPageMedia, type InkPageMedia, type InkPageMediaDeps } from "../ui/use-ink-page-media";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Host(props: { deps: InkPageMediaDeps; out: { current: InkPageMedia | null } }) {
  props.out.current = useInkPageMedia(props.deps);
  return null;
}

test("removing a page image shows an Undo that puts it back", async () => {
  // The hook binds the paste door to the window; nothing pastes here.
  const g = globalThis as { window?: unknown };
  const oldWin = g.window;
  g.window = { addEventListener() {}, removeEventListener() {} };
  try {
    await removeAndUndo();
  } finally {
    g.window = oldWin;
  }
});

async function removeAndUndo() {
  const path = "n1/bg.png";
  const writes: string[] = [];
  let saves = 0;
  const textPagesRef = { current: [typedCore().withInkPageBackground("", path), ""] };
  const d = {
    noteId: "n1",
    pageSize: { width: 100, height: 100 },
    figuresRef: { current: [] },
    // The reader is on page 2, so the worker is not involved.
    pageIndexRef: { current: 1 },
    textPagesRef,
    pagesRef: { current: [{ chunkId: "c0", chunk: null, paper: "blank" }, { chunkId: "c1", chunk: null, paper: "blank" }] },
    noteBody: () => `![](vault:${path})`,
    chunks: { write: async (_n: string, id: string) => void writes.push(id) },
    assets: { upload: async () => path, fetchBlob: async () => new Blob(["x"]) },
    wrapRef: { current: null },
    scheduleSave: () => void saves++,
    setUnavailable() {},
    onFiguresChange() {},
    onBackgroundReady() {},
    onBackgroundCleared() {},
  } as unknown as InkPageMediaDeps;
  const out: { current: InkPageMedia | null } = { current: null };
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(Host, { deps: d, out }));
  });
  await act(async () => {
    await out.current!.onRemovePageBackground(0);
  });
  assert.equal(typedCore().inkPageBackground(textPagesRef.current[0]!), null, "the image is off");
  assert.deepEqual(writes, ["c0"]);

  await act(async () => {
    const toast = toasts.snapshot().find((t) => t.message === "Page image removed");
    assert.equal(toast?.actionLabel, "Undo", "the removal says so, with an Undo");
    toasts.act(toast!.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(typedCore().inkPageBackground(textPagesRef.current[0]!), path, "Undo names it again");
  assert.deepEqual(writes, ["c0", "c0"], "and rewrites the chunk header");
  assert.equal(saves, 2);
  act(() => r.unmount());
}
