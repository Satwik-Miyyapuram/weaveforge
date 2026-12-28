/**
 * The note's saves never write over ink that could not be read (18-01, 21-17).
 *
 * A sidecar load that fails leaves the note with no pages, so nothing is
 * saved, and says so. A page whose chunk failed to read is shown empty and is
 * never written, since writing it would replace the stored strokes with only
 * the new ones.
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, useState } from "react";
import { act, create } from "react-test-renderer";



import { InkNoFolderError, MemoryInkChunkStore, type InkStoredPage } from "../application/parts-1";
import { awaitInkWrites } from "../application/parts";
import { INK_NEEDS_FOLDER, INK_SAVE_DELAY_MS, INK_SAVE_FAILED, useInkNoteStore } from "../ui/use-ink-note-store";
import { useInkWorkerRpc, type InkSave } from "../ui/use-ink-worker-rpc";
import { migrateToFlowingNote } from "../ui/ink-flowing-migrate";
import { decodeInkChunk, decodeInkFlowChunk, encodeInkChunk, pageFromChunk, type InkPage } from "@weaveforge/core";
import { readyCore, typedCore } from "@/lib/rust-core";
import { testChunkId } from "./test-chunk-id";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = "01HZZZZZZZZZZZZZZZZZZZZZZZ";

/** A memory store that records writes, and can fail its listing or some reads. */
class RecordingStore extends MemoryInkChunkStore {
  writes: string[] = [];
  removes: string[] = [];
  constructor(private readonly fail: { list?: boolean; read?: Set<string> } = {}) {
    super();
  }
  override async list(noteId: string): Promise<string[]> {
    if (this.fail.list) throw new Error("EACCES: folder unreadable");
    return super.list(noteId);
  }
  override async read(noteId: string, chunkId: string): Promise<Uint8Array | null> {
    if (this.fail.read?.has(chunkId)) throw new Error("EIO: read failed");
    return super.read(noteId, chunkId);
  }
  override async write(noteId: string, chunkId: string, bytes: Uint8Array): Promise<void> {
    this.writes.push(chunkId);
    return super.write(noteId, chunkId, bytes);
  }
  override async remove(noteId: string, chunkId: string): Promise<void> {
    this.removes.push(chunkId);
    return super.remove(noteId, chunkId);
  }
}

type Handle = ReturnType<typeof useInkNoteStore>;

const mounted: ReturnType<typeof create>[] = [];
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

/** Mount the hook on one page of `pageOrder`, the worker answering with `save`. */
function mount(
  chunks: RecordingStore,
  pageOrder: string[],
  save = { bytes: new Uint8Array([9]) as Uint8Array | null, cleared: false },
  requestSave: () => Promise<InkSave> = async () => ({ ...save, pageIndex: 0 }),
  onSaveBody?: (body: string) => Promise<void>,
  more: Pick<Parameters<typeof useInkNoteStore>[0], "rowsOfLine" | "backup" | "seamless"> = {},
) {
  const saved: string[] = [];
  const pagesRef: { current: InkStoredPage[] | null } = { current: null };
  let handle: Handle | null = null;
  // Stable across renders, as the host's refs and callbacks are.
  const metaRef = { current: { ...typedCore().defaultInkNoteMeta(), pageOrder } };
  const textPagesRef = { current: pageOrder.map(() => "") };
  const onSave = onSaveBody ?? (async (body: string) => void saved.push(body));
  const noop = () => {};
  function Probe() {
    handle = useInkNoteStore({
      noteId: NOTE,
      onSave,
      chunks,
      metaRef,
      pagesRef,
      textPagesRef,
      requestSave,
      pageIndex: 0,
      pageCount: 1,
      setPageCount: noop,
      setPageIndex: noop,
      ...more,
    });
    return null;
  }
  act(() => void mounted.push(create(createElement(Probe))));
  return { handle: () => handle!, pagesRef, textPagesRef, metaRef, saved };
}

/** Let the load, and any save it started, finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
  }
}

test("a sidecar load that fails says so and saves nothing (21-17)", async () => {
  const chunks = new RecordingStore({ list: true });
  const { handle, pagesRef, saved } = mount(chunks, [testChunkId()]);
  await settle();
  assert.match(handle().loadError ?? "", /could not be loaded/);
  assert.equal(pagesRef.current, null);
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.writes, []);
  assert.deepEqual(saved, []);
});

test("a note with no workspace folder takes no ink (F97 no-folder loss)", async () => {
  class NoFolderStore extends RecordingStore {
    override async list(): Promise<string[]> {
      throw new InkNoFolderError();
    }
  }
  const { handle } = mount(new NoFolderStore(), [testChunkId()]);
  // Before the load answers, nothing is known to be saveable either.
  assert.equal(handle().canInk, false);
  await settle();
  assert.equal(handle().loadError, INK_NEEDS_FOLDER);
  assert.equal(handle().canInk, false);
});

test("a note whose pages loaded takes ink", async () => {
  const { handle } = mount(new RecordingStore(), [testChunkId()]);
  await settle();
  assert.equal(handle().canInk, true);
});

test("a page that could not be read is never written over (18-01)", async () => {
  const id = testChunkId();
  const chunks = new RecordingStore({ read: new Set([id]) });
  await chunks.write(NOTE, id, new Uint8Array([1, 2, 3]));
  chunks.writes = [];
  const { handle, pagesRef } = mount(chunks, [id]);
  await settle();
  assert.equal(pagesRef.current?.[0]?.unreadable, true);
  assert.match(handle().loadError ?? "", /could not be read/);
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.writes, []);
  assert.deepEqual(chunks.removes, []);
});

test("an unreadable page is not removed when the worker reports it cleared", async () => {
  const id = testChunkId();
  const chunks = new RecordingStore({ read: new Set([id]) });
  await chunks.write(NOTE, id, new Uint8Array([1]));
  const { handle, pagesRef } = mount(chunks, [id], { bytes: null, cleared: true });
  await settle();
  // Force the guard the remove path checks, as a page that showed strokes would.
  pagesRef.current![0]!.chunk = new Uint8Array([1]);
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.removes, []);
});

test("a page that read cleanly is saved as before", async () => {
  const id = testChunkId();
  const chunks = new RecordingStore();
  await chunks.write(NOTE, id, new Uint8Array([1]));
  chunks.writes = [];
  const { handle, saved } = mount(chunks, [id]);
  await settle();
  assert.equal(handle().loadError, null);
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.writes, [id]);
  assert.deepEqual([...(await chunks.read(NOTE, id))!], [9]);
  assert.equal(saved.length, 1);
});

type Log = { level: string; source: string; message: string; detail?: string };

/** Run with a desktop bridge that records app-log lines and unhandled rejections. */
async function withAppLog(run: (logs: Log[]) => Promise<void>): Promise<unknown[]> {
  const logs: Log[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  const g = globalThis as { window?: unknown };
  const original = g.window;
  g.window = { weaveforge: { fetchTitle: () => Promise.resolve({}), reportAppLog: (entry: Log) => void logs.push(entry) } };
  process.on("unhandledRejection", onUnhandled);
  try {
    await run(logs);
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    process.off("unhandledRejection", onUnhandled);
    g.window = original;
  }
  return unhandled;
}

test("a worker that goes away settles its pending save and export (21-14)", async () => {
  let rpc: ReturnType<typeof useInkWorkerRpc> | null = null;
  const sendRef = { current: () => {} };
  function Probe() {
    rpc = useInkWorkerRpc({ sendRef, initialPageSize: { width: 10, height: 10 } });
    return null;
  }
  act(() => void mounted.push(create(createElement(Probe))));
  const save = rpc!.requestSave();
  const png = rpc!.requestExport();
  act(() => rpc!.onEvent({ type: "disposed" }));
  assert.deepEqual(await save, { bytes: null, pageIndex: -1, cleared: false });
  assert.equal(await png, null);
});

test("a save the worker never made removes nothing (21-14)", async () => {
  const id = testChunkId();
  const chunks = new RecordingStore();
  await chunks.write(NOTE, id, new Uint8Array([1]));
  chunks.writes = [];
  const { handle, saved } = mount(chunks, [id], undefined, async () => ({ bytes: null, pageIndex: -1, cleared: false }));
  await settle();
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.writes, []);
  assert.deepEqual(chunks.removes, []);
  assert.deepEqual([...(await chunks.read(NOTE, id))!], [1]);
  assert.equal(saved.length, 1);
});

test("a save that fails is logged and said, and its write still settles (21-18)", async () => {
  const id = testChunkId();
  const chunks = new RecordingStore();
  let logs: Log[] = [];
  let message: string | null = null;
  const unhandled = await withAppLog(async (captured) => {
    logs = captured;
    const { handle } = mount(chunks, [id], undefined, () => Promise.reject(new Error("disk full")));
    await settle();
    handle().flushSave(true);
    await settle();
    await awaitInkWrites(NOTE);
    message = handle().loadError;
  });
  assert.deepEqual(unhandled, []);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.source, "ink");
  assert.match(logs[0]!.detail ?? "", /disk full/);
  assert.equal(message, INK_SAVE_FAILED);
});

test("added and filled-in pages each get a text page and the note's paper (21-11)", async () => {
  const chunks = new RecordingStore();
  const { handle, pagesRef, textPagesRef, metaRef } = mount(chunks, [testChunkId()]);
  await settle();
  act(() => void handle().onAddPage());
  act(() => handle().ensurePageCount(4));
  await settle();
  assert.equal(pagesRef.current!.length, 4);
  assert.equal(textPagesRef.current.length, 4);
  for (const page of pagesRef.current!.slice(1)) {
    assert.equal(page.chunk, null);
    assert.equal(page.paper, metaRef.current.paper);
  }
  assert.equal(new Set(pagesRef.current!.map((p) => p.chunkId)).size, 4);
});

test("a note with more text pages than ink pages gets ink pages to match, not one more text page each time", async () => {
  // The text flow asks for as many pages as there is text; a text page per added page kept
  // the text one ahead, and the note grew blank pages without end.
  const chunks = new RecordingStore();
  const { handle, pagesRef, textPagesRef } = mount(chunks, [testChunkId()]);
  await settle();
  textPagesRef.current = ["Page one text.", "Page two text."];
  act(() => handle().ensurePageCount(textPagesRef.current.length));
  await settle();
  assert.equal(pagesRef.current!.length, 2);
  assert.deepEqual(textPagesRef.current, ["Page one text.", "Page two text."]);
});

test("a body save that fails is logged and resolves, so a loop of them goes on (21-24)", async () => {
  const chunks = new RecordingStore();
  let logs: Log[] = [];
  let message: string | null = null;
  let calls = 0;
  const unhandled = await withAppLog(async (captured) => {
    logs = captured;
    const { handle } = mount(chunks, [testChunkId()], undefined, undefined, async () => {
      calls += 1;
      throw new Error("offline");
    });
    await settle();
    for (let i = 0; i < 2; i++) await handle().saveBody();
    await act(async () => {});
    message = handle().loadError;
  });
  assert.deepEqual(unhandled, []);
  assert.equal(calls, 2);
  assert.equal(logs.length, 2);
  assert.match(logs[0]!.detail ?? "", /offline/);
  assert.equal(message, INK_SAVE_FAILED);
});

test("F97-P1-3: a save pending at a note switch lands in the old note, not the new one", async () => {
  const id = testChunkId();
  const chunks = new RecordingStore();
  await chunks.write(NOTE, id, new Uint8Array([1]));
  chunks.writes = [];
  const other = "01HYYYYYYYYYYYYYYYYYYYYYYY";
  const pagesRef: { current: InkStoredPage[] | null } = { current: null };
  const metaRef = { current: { ...typedCore().defaultInkNoteMeta(), pageOrder: [id] } };
  const textPagesRef = { current: [""] };
  const onSave = async () => {};
  const requestSave = async () => ({ bytes: new Uint8Array([9]), cleared: false, pageIndex: 0 });
  const noop = () => {};
  let handle: Handle | null = null;
  function Probe({ noteId }: { noteId: string }) {
    handle = useInkNoteStore({
      noteId, onSave, chunks, metaRef, pagesRef, textPagesRef, requestSave,
      pageIndex: 0, pageCount: 1, setPageCount: noop, setPageIndex: noop,
    });
    return null;
  }
  let renderer: ReturnType<typeof create> | null = null;
  act(() => void (renderer = create(createElement(Probe, { noteId: NOTE }))));
  mounted.push(renderer!);
  await settle();
  act(() => handle!.scheduleSave());
  act(() => renderer!.update(createElement(Probe, { noteId: other })));
  await settle();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, INK_SAVE_DELAY_MS + 100));
  });
  await settle();
  await awaitInkWrites(NOTE);
  await awaitInkWrites(other);
  assert.deepEqual([...(await chunks.read(NOTE, id))!], [9]);
  assert.deepEqual(await chunks.list(other), []);
});

test("ink still on its debounce is written when the window goes away (quit loses the last stroke)", async () => {
  const g = globalThis as { window?: unknown };
  const had = "window" in g;
  const before = g.window;
  const win = new EventTarget();
  g.window = win;
  try {
    const id = testChunkId();
    const chunks = new RecordingStore();
    await chunks.write(NOTE, id, new Uint8Array([1]));
    chunks.writes = [];
    const { handle } = mount(chunks, [id]);
    await settle();
    act(() => handle().scheduleSave());
    win.dispatchEvent(new Event("pagehide"));
    await settle();
    await awaitInkWrites(NOTE);
    // Well inside INK_SAVE_DELAY_MS: only the pagehide flush can have written it.
    assert.deepEqual(chunks.writes, [id]);
  } finally {
    if (had) g.window = before;
    else delete g.window;
  }
});
test("ink still on its debounce is written when the app goes to the background (Android)", async () => {
  const g = globalThis as { window?: unknown; document?: unknown };
  const had = "document" in g;
  const hadWin = "window" in g;
  const before = g.document;
  const beforeWin = g.window;
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  g.document = doc;
  // A browser has both; no pagehide fires here, so only the background flush can write.
  g.window = new EventTarget();
  try {
    const id = testChunkId();
    const chunks = new RecordingStore();
    await chunks.write(NOTE, id, new Uint8Array([1]));
    chunks.writes = [];
    const { handle } = mount(chunks, [id]);
    await settle();
    act(() => handle().scheduleSave());
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await awaitInkWrites(NOTE);
    // Well inside INK_SAVE_DELAY_MS: only the visibilitychange flush can have written it.
    assert.deepEqual(chunks.writes, [id]);
  } finally {
    if (had) g.document = before;
    else delete g.document;
    if (hadWin) g.window = beforeWin;
    else delete g.window;
  }
});
/** Mount the hook on a body the test can change, as the pane does on a file edit. */
function mountOnBody(chunks: RecordingStore, text: string) {
  const meta = { ...typedCore().defaultInkNoteMeta(), pageOrder: [testChunkId()] };
  const bodyOf = (t: string) => readyCore().writeInkNoteBody(meta, t);
  const metaRef = { current: meta };
  const textPagesRef = { current: [text] };
  const pagesRef: { current: InkStoredPage[] | null } = { current: null };
  const saved: string[] = [];
  let handle: Handle | null = null;
  let setBody: (body: string) => void = () => {};
  const onSave = async (body: string) => {
    saved.push(body);
    setBody(body);
  };
  const noop = () => {};
  function Probe() {
    const [body, set] = useState(bodyOf(text));
    setBody = set;
    handle = useInkNoteStore({
      noteId: NOTE,
      body,
      onSave,
      chunks,
      metaRef,
      pagesRef,
      textPagesRef,
      requestSave: async () => ({ bytes: null, cleared: false, pageIndex: 0 }),
      pageIndex: 0,
      pageCount: 1,
      setPageCount: noop,
      setPageIndex: noop,
    });
    return null;
  }
  act(() => void mounted.push(create(createElement(Probe))));
  return { handle: () => handle!, textPagesRef, saved, bodyOf, edit: (body: string) => act(() => setBody(body)) };
}

class CountingStore extends RecordingStore {
  lists = 0;
  override async list(noteId: string): Promise<string[]> {
    this.lists += 1;
    return super.list(noteId);
  }
}

test("a body edited outside the app reloads the ink view with its text", async () => {
  const chunks = new CountingStore();
  const { textPagesRef, bodyOf, edit } = mountOnBody(chunks, "old");
  await settle();
  const loads = chunks.lists;
  edit(bodyOf("new text"));
  await settle();
  assert.deepEqual(textPagesRef.current, ["new text"]);
  assert.ok(chunks.lists > loads, "the ink was loaded again");
});

test("the note's own save coming back does not reload the ink view", async () => {
  const chunks = new CountingStore();
  const { handle, textPagesRef, saved } = mountOnBody(chunks, "mine");
  await settle();
  const loads = chunks.lists;
  await act(async () => {
    await handle().saveBody();
  });
  await settle();
  assert.equal(saved.length, 1);
  assert.deepEqual(textPagesRef.current, ["mine"]);
  assert.equal(chunks.lists, loads);
});

test("a save after an outside edit writes the edited text, not the old one", async () => {
  const chunks = new CountingStore();
  const { handle, saved, bodyOf, edit } = mountOnBody(chunks, "old");
  await settle();
  edit(bodyOf("edited elsewhere"));
  await settle();
  await act(async () => {
    await handle().saveBody();
  });
  assert.ok(saved.at(-1)!.includes("edited elsewhere"));
  assert.ok(!saved.at(-1)!.includes("old"));
});

test("an outside edit bumps the reload count so the canvas loads its page again, and an own save does not", async () => {
  const chunks = new CountingStore();
  const { handle, bodyOf, edit } = mountOnBody(chunks, "old");
  await settle();
  const first = handle().reload;
  await act(async () => {
    await handle().saveBody();
  });
  await settle();
  assert.equal(handle().reload, first, "own save");
  edit(bodyOf("edited elsewhere"));
  await settle();
  assert.ok(handle().reload > first, "outside edit");
});

/** A one-sheet flowing note, made as the app made them: paged, then moved. */
async function flowingChunk(chunks: RecordingStore): Promise<string> {
  const id = testChunkId();
  const page: InkPage = {
    width: 2100,
    height: 2970,
    paper: "blank",
    background: 0,
    strokes: [{ points: [400, 300, 420, 310], pressures: [128, 128], width: 20, tool: "pen", colour: "blue", t0: 0, shape: "none", lineIndex: 0 }],
    lines: [],
  };
  await chunks.write(NOTE, id, await encodeInkChunk(page));
  const meta = { ...typedCore().defaultInkNoteMeta(), pages: 1, pageOrder: [id] };
  assert.ok(await migrateToFlowingNote(chunks, NOTE, meta, [""], () => 1, async () => {}, async () => {}));
  chunks.writes = [];
  chunks.removes = [];
  return id;
}

test("a flowing note opens paged again: its chunk goes back to version 1 after a backup, and the body is saved", async () => {
  const chunks = new RecordingStore();
  const id = await flowingChunk(chunks);
  const backups: string[][] = [];
  const { pagesRef, saved } = mount(chunks, [id], undefined, undefined, undefined, {
    rowsOfLine: () => 1,
    backup: async (_note, _body, old) => void backups.push([...old.keys()]),
  });
  await settle();
  assert.deepEqual(backups, [[id]]);
  assert.equal(saved.length, 1);
  const chunk = pagesRef.current?.[0]?.chunk;
  assert.ok(chunk);
  await assert.rejects(decodeInkFlowChunk(chunk));
  assert.equal(pagesRef.current?.[0]?.unreadable, undefined);
});

test("a flowing chunk that could not move back is shown unreadable and never written over", async () => {
  const chunks = new RecordingStore();
  const id = await flowingChunk(chunks);
  // No backup: the move back does not run.
  const { handle, pagesRef } = mount(chunks, [id]);
  await settle();
  assert.equal(pagesRef.current?.[0]?.unreadable, true);
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.writes, []);
  assert.deepEqual(chunks.removes, []);
});

const A4 = 2970;

function strokePage(points: number[]): InkPage {
  return {
    width: 2100,
    height: A4,
    paper: "blank",
    background: 0,
    strokes: [{ points, pressures: points.filter((_, i) => i % 2 === 0).map(() => 128), width: 20, tool: "pen", colour: "blue", t0: 0, shape: "none", lineIndex: 0 }],
    lines: [],
  };
}

async function pointsIn(chunks: RecordingStore, id: string): Promise<(readonly number[])[]> {
  const bytes = await chunks.read(NOTE, id);
  return bytes ? pageFromChunk(await decodeInkChunk(bytes)).strokes.map((s) => s.points) : [];
}

/** A paged note: one stroke on page 0, one on page 1, each in its page's own units. */
async function pagedNote(chunks: RecordingStore): Promise<string[]> {
  const ids = [testChunkId(), testChunkId()];
  await chunks.write(NOTE, ids[0]!, await encodeInkChunk(strokePage([400, 100, 420, 110])));
  await chunks.write(NOTE, ids[1]!, await encodeInkChunk(strokePage([400, 200, 420, 210])));
  chunks.writes = [];
  return ids;
}

test("a paged note with no page image opens as one sheet, and its one-sheet save goes back into each page's chunk", async () => {
  const chunks = new RecordingStore();
  const ids = await pagedNote(chunks);
  // The worker's save of the one sheet: page 1's stroke now sits a page further down, plus a new one on page 1.
  const merged = await encodeInkChunk({
    ...strokePage([]),
    strokes: [
      strokePage([400, 100, 420, 110]).strokes[0]!,
      strokePage([400, A4 + 200, 420, A4 + 210]).strokes[0]!,
      strokePage([50, A4 + 900, 60, A4 + 905]).strokes[0]!,
    ],
  });
  const { handle } = mount(chunks, ids, { bytes: merged, cleared: false }, undefined, undefined, { seamless: true });
  await settle();
  assert.equal(handle().seamless, true);
  handle().flushSave(true);
  await settle();
  assert.deepEqual(await pointsIn(chunks, ids[0]!), [[400, 100, 420, 110]]);
  // Stored version 1, in page 1's own units: the note still opens as pages anywhere else.
  assert.deepEqual(await pointsIn(chunks, ids[1]!), [[400, 200, 420, 210], [50, 900, 60, 905]]);
});

test("a note with a page image stays paged", async () => {
  const chunks = new RecordingStore();
  const ids = await pagedNote(chunks);
  const { handle, textPagesRef } = mount(chunks, ids, undefined, undefined, undefined, { seamless: true });
  textPagesRef.current = ["", "![page background](vault:attachments/a.png)"];
  await settle();
  assert.equal(handle().seamless, false);
});

test("a cleared one-sheet save removes every page's ink, even when the first page had none", async () => {
  const chunks = new RecordingStore();
  const ids = [testChunkId(), testChunkId()];
  await chunks.write(NOTE, ids[1]!, await encodeInkChunk(strokePage([400, 200, 420, 210])));
  const { handle } = mount(chunks, ids, { bytes: null, cleared: true }, undefined, undefined, { seamless: true });
  await settle();
  handle().flushSave(true);
  await settle();
  assert.deepEqual(chunks.removes, [ids[1]!]);
  assert.equal(await chunks.read(NOTE, ids[1]!), null);
});

test("leaving the one sheet saves its ink first, then the note is paged", async () => {
  const chunks = new RecordingStore();
  const ids = await pagedNote(chunks);
  const merged = await encodeInkChunk({
    ...strokePage([]),
    strokes: [strokePage([400, 100, 420, 110]).strokes[0]!, strokePage([7, A4 + 8, 9, A4 + 10]).strokes[0]!],
  });
  const { handle } = mount(chunks, ids, { bytes: merged, cleared: false }, undefined, undefined, { seamless: true });
  await settle();
  handle().scheduleSave();
  await act(async () => {
    await handle().leaveSeamless();
  });
  await settle();
  assert.equal(handle().seamless, false);
  assert.deepEqual(await pointsIn(chunks, ids[1]!), [[7, 8, 9, 10]]);
});

test("blank pages after the last page with ink or text are dropped from a one-sheet note", async () => {
  const chunks = new RecordingStore();
  const ids = await pagedNote(chunks);
  const blanks = [testChunkId(), testChunkId(), testChunkId()];
  const { handle, pagesRef, textPagesRef } = mount(chunks, [...ids, ...blanks], undefined, undefined, undefined, { seamless: true });
  textPagesRef.current = ["", "", "some text", "", ""];
  await settle();
  assert.equal(handle().seamless, true);
  assert.equal(pagesRef.current?.length, 3);
  assert.equal(textPagesRef.current.length, 3);
});

test("in-flight persist from an old note does not overwrite the new note's pagesRef after note switch", async () => {
  const idA = testChunkId();
  const idB = testChunkId();
  const other = "01HYYYYYYYYYYYYYYYYYYYYYYY";
  let releaseWriteA!: () => void;
  class DelayedWriteStore extends RecordingStore {
    override async write(noteId: string, chunkId: string, bytes: Uint8Array): Promise<void> {
      if (noteId === NOTE && chunkId === idA) {
        await new Promise<void>((resolve) => {
          releaseWriteA = resolve;
        });
      }
      return super.write(noteId, chunkId, bytes);
    }
  }
  const chunks = new DelayedWriteStore();
  await chunks.write(other, idB, new Uint8Array([7]));
  chunks.writes = [];

  const pagesRef: { current: InkStoredPage[] | null } = { current: null };
  const metaRef = { current: { ...typedCore().defaultInkNoteMeta(), pageOrder: [idA] } };
  const textPagesRef = { current: [""] };
  const onSave = async () => {};
  const requestSave = async () => ({ bytes: new Uint8Array([9]), cleared: false, pageIndex: 0 });
  const noop = () => {};
  let handle: Handle | null = null;
  function Probe({ noteId }: { noteId: string }) {
    handle = useInkNoteStore({
      noteId,
      onSave,
      chunks,
      metaRef,
      pagesRef,
      textPagesRef,
      requestSave,
      pageIndex: 0,
      pageCount: 1,
      setPageCount: noop,
      setPageIndex: noop,
    });
    return null;
  }
  let renderer: ReturnType<typeof create> | null = null;
  act(() => void (renderer = create(createElement(Probe, { noteId: NOTE }))));
  mounted.push(renderer!);
  await settle();

  // Start Note A's save (blocked in chunks.write), then switch to Note B.
  act(() => handle!.scheduleSave());
  metaRef.current = { ...typedCore().defaultInkNoteMeta(), pageOrder: [idB] };
  act(() => renderer!.update(createElement(Probe, { noteId: other })));
  await settle();
  assert.deepEqual(pagesRef.current?.map((p) => p.chunkId), [idB], "Note B loaded its own pages");

  // Now let Note A's chunk write finish.
  releaseWriteA();
  await settle();
  await awaitInkWrites(NOTE);
  assert.deepEqual(pagesRef.current?.map((p) => p.chunkId), [idB], "Note A's late persist did not clobber Note B's pagesRef");
});

test("persist preserves pages appended concurrently while its chunk write is in flight", async () => {
  const id0 = testChunkId();
  let releaseWrite!: () => void;
  class DelayedWriteStore extends RecordingStore {
    override async write(noteId: string, chunkId: string, bytes: Uint8Array): Promise<void> {
      if (chunkId === id0) {
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
      }
      return super.write(noteId, chunkId, bytes);
    }
  }
  const chunks = new DelayedWriteStore();
  const { handle, pagesRef } = mount(chunks, [id0]);
  await settle();

  handle().flushSave(true);
  await settle();
  // Append a new page while page 0's write is still in flight.
  act(() => void handle().appendPage());
  assert.equal(pagesRef.current?.length, 2);

  releaseWrite();
  await settle();
  await awaitInkWrites(NOTE);
  assert.equal(pagesRef.current?.length, 2, "concurrently appended page survived persist completion");
  assert.deepEqual([...(pagesRef.current?.[0]?.chunk ?? [])], [9]);
});
