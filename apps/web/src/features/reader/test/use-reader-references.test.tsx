/**
 * Reference lookups (24-14 to 24-17): the dead link toggle is gone, a lookup
 * that lands after the document changed writes nothing, the prefetch queue
 * reads the current resolutions, and a failed prefetch is logged.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { ParsedReference, ReaderOutlineItem } from "@weaveforge/core";

import type { ResolvedReference } from "../application/parts-2";
import { useReaderReferences } from "../ui/pdf-reader/use-reader-references";
import { loadTestCore } from "@/lib/test/load-test-core";
import type { PageTextItem } from "@weaveforge/wasm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

before(loadTestCore);

type Log = { level: string; source: string; message: string; detail?: string };
const logs: Log[] = [];
(globalThis as { window?: unknown }).window = {
  localStorage: { getItem: () => null, setItem: () => {} },
  weaveforge: { fetchTitle: () => Promise.resolve({}), reportAppLog: (entry: Log) => void logs.push(entry) },
};

function run(str: string, y: number, size = 10): PageTextItem {
  return { str, transform: [size, 0, 0, size, 72, y], width: str.length * size * 0.5, height: size, hasEOL: true };
}
const prose = (y: number) => run("Body prose of the paper goes here and here.", y);
// The three-page document from reader-references.test.ts: three entries.
const pageItems = new Map<number, readonly PageTextItem[]>([
  [1, [
    run("Attention [1] works.", 700),
    run("See Fig. 2 for the layout.", 688),
    ...Array.from({ length: 8 }, (_, i) => prose(676 - i * 12)),
  ]],
  [2, [run("Figure 2: The layout.", 640), ...Array.from({ length: 8 }, (_, i) => prose(600 - i * 12))]],
  [3, [
    run("References", 700, 13),
    run("[1] Vaswani A. Attention is all you need. NeurIPS, 2017.", 686),
    run("[2] Devlin J. BERT. NAACL, 2019.", 672),
    run("[3] Smith J. A third entry. JMLR, 2018.", 658),
  ]],
]);
const noLinks = new Map();
const noOutline: never[] = [];

type Lookup = (key: string, entry: ParsedReference) => Promise<ResolvedReference>;
type Refs = ReturnType<typeof useReaderReferences>;

type Pages = typeof pageItems | null;

function mount(contentHash: string, lookup: Lookup, items: Pages = pageItems) {
  let refs: Refs | null = null;
  function Probe({ hash, pages }: { hash: string; pages: Pages }) {
    refs = useReaderReferences({
      pageItems: pages,
      pageLinks: noLinks,
      outline: noOutline,
      contentHash: hash,
      setPage: () => {},
      lookup,
    });
    return null;
  }
  let root: ReactTestRenderer | null = null;
  act(() => {
    root = create(createElement(Probe, { hash: contentHash, pages: items }));
  });
  return {
    get: () => refs!,
    rerender: (hash: string, pages: Pages = items) =>
      act(() => root!.update(createElement(Probe, { hash, pages }))),
    unmount: () => act(() => root!.unmount()),
  };
}

const found = (title: string): ResolvedReference =>
  ({ status: "resolved", metadata: { title }, sourceId: "test" }) as ResolvedReference;

test("the hook no longer offers a citation-link toggle (24-14)", () => {
  const h = mount("", async () => found("x"), new Map());
  assert.equal("toggle" in h.get(), false);
  assert.equal("enabled" in h.get(), false);
  h.unmount();
});

test("a lookup that lands after the document changed writes nothing (24-15)", async () => {
  let settle: (v: ResolvedReference) => void = () => {};
  const h = mount("", () => new Promise((r) => (settle = r)), new Map());
  const entry = { index: 7, raw: "x", title: "x", authors: [], page: 1, x: 0, y: 0 } as ParsedReference;
  act(() => h.get().ensureResolved(entry));
  assert.equal(h.get().resolutions.get(7)?.status, "pending");
  h.rerender("other-doc", new Map());
  assert.equal(h.get().resolutions.size, 0);
  await act(async () => {
    settle(found("late"));
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.equal(h.get().resolutions.has(7), false);
  h.unmount();
});

test("the prefetch queue skips an entry resolved meanwhile (24-16)", async () => {
  const calls: number[] = [];
  const pending = new Map<number, (v: ResolvedReference) => void>();
  const h = mount("doc", (_key, entry) => {
    calls.push(entry.index);
    return new Promise((r) => pending.set(entry.index, r));
  });
  assert.equal(h.get().index.references.length, 3);
  act(() => h.get().startPrefetch());
  assert.deepEqual(calls, [1]);
  // The popover asks for entry 2 directly while the queue waits on entry 1.
  act(() => h.get().ensureResolved(h.get().index.byIndex.get(2)!));
  await act(async () => {
    pending.get(2)!(found("two"));
    await new Promise((r) => setTimeout(r, 0));
  });
  await act(async () => {
    pending.get(1)!(found("one"));
    await new Promise((r) => setTimeout(r, 1100));
  });
  // Entry 2 is not looked up a second time; the queue moves on to entry 3.
  assert.deepEqual(calls, [1, 2, 3]);
  h.get().stopPrefetch();
  h.unmount();
});

test("a failed prefetch is logged and marked unresolved (24-17)", async () => {
  logs.length = 0;
  const h = mount("doc", async () => {
    throw new Error("lookup down");
  });
  await act(async () => {
    h.get().startPrefetch();
    await new Promise((r) => setTimeout(r, 0));
  });
  h.get().stopPrefetch();
  assert.equal(h.get().resolutions.get(1)?.status, "unresolved");
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.source, "reader.references");
  assert.match(logs[0]!.detail ?? "", /lookup down/);
  h.unmount();
});
test("the citation index outlives the page items once they are let go (P3)", () => {
  const h = mount("doc", async () => found("x"));
  assert.equal(h.get().index.references.length, 3);
  assert.ok(h.get().index.mentionsByPage.size > 0);
  // Settled for these very pages: the reader may let them go now.
  assert.equal(h.get().analysisSettled, true);
  // The reader drops its whole-document copy of the items after analysis.
  h.rerender("doc", null);
  assert.equal(h.get().analysisSettled, false);
  assert.equal(h.get().index.references.length, 3);
  assert.ok(h.get().index.mentionsByPage.size > 0);
  // An empty document still clears it.
  h.rerender("doc", new Map());
  assert.equal(h.get().index.references.length, 0);
  h.unmount();
});

test("bookmarks that arrive after the items went are analysed again from re-read pages (P3)", async () => {
  let refs: Refs | null = null;
  const reads: number[] = [];
  const readPageItems = async (n: number) => {
    reads.push(n);
    return pageItems.get(n) ?? [];
  };
  function Probe({ pages, outline }: { pages: Pages; outline: readonly ReaderOutlineItem[] }) {
    refs = useReaderReferences({
      pageItems: pages,
      pageLinks: noLinks,
      outline,
      contentHash: "doc",
      setPage: () => {},
      lookup: async () => found("x"),
      numPages: 3,
      readPageItems,
    });
    return null;
  }
  let root!: ReactTestRenderer;
  act(() => {
    root = create(createElement(Probe, { pages: pageItems, outline: noOutline }));
  });
  assert.equal(refs!.analysisSettled, true);
  assert.notDeepEqual(refs!.analysis.sections.map((s) => s.title), ["Intro"]);
  // The items go; the outline has not changed, so nothing is read again.
  await act(async () => {
    root.update(createElement(Probe, { pages: null, outline: noOutline }));
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.deepEqual(reads, []);
  // The PDF's own bookmarks land late: the analysis must take them in.
  const bookmarks: ReaderOutlineItem[] = [{ title: "Intro", pageNumber: 1 }];
  await act(async () => {
    root.update(createElement(Probe, { pages: null, outline: bookmarks }));
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.deepEqual(reads, [1, 2, 3]);
  assert.deepEqual(refs!.analysis.sections.map((s) => s.title), ["Intro"]);
  assert.equal(refs!.index.references.length, 3);
  assert.equal(refs!.isAnalyzing, false);
  act(() => root.unmount());
});

test("the analysis kept for a 200-page paper holds no page text (P3)", () => {
  const body = Array.from({ length: 20 }, (_, i) => prose(700 - i * 12));
  const many = new Map<number, readonly PageTextItem[]>(Array.from({ length: 200 }, (_, i) => [i + 1, body]));
  const h = mount("doc", async () => found("x"), many);
  const kept = h.get().analysis;
  // 200 pages x 20 lines of prose is ~180 KB of text; none of it stays.
  assert.equal("pages" in kept, false);
  const size = JSON.stringify(kept).length;
  assert.ok(size < 4096, `kept analysis is ${size} chars`);
  h.unmount();
});
