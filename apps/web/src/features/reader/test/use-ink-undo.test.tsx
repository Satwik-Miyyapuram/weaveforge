/**
 * The undo stack records only writes that landed (23-01), and a lasso delete
 * is one step, not one per mark (23-16).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import type { NewReaderAnnotation, ReaderAnnotation } from "@weaveforge/core";

import { useInkUndo, type InkUndo } from "../ui/pdf-reader/use-ink-undo";
import { useAnnotationActions, type AnnotationActions } from "../ui/pdf-reader/use-annotation-actions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { window?: unknown }).window ??= { getSelection: () => null };

function ann(id: string): ReaderAnnotation {
  return {
    id,
    origin: "local",
    zoteroKey: null,
    type: "ink",
    color: "#ff6666",
    text: "",
    comment: "",
    tags: [],
    anchor: { zoteroPosition: { pageIndex: 0, paths: [[0, 0, 1, 1]], width: 1 } },
    sortIndex: "00000|000000|00000",
    createdAt: "2026-09-18T00:00:00.000Z",
    updatedAt: "2026-09-18T00:00:00.000Z",
    syncState: "local",
  } as ReaderAnnotation;
}

type Writes = Pick<AnnotationActions, "persistDraft" | "removeLocal" | "saveAnchor">;

function mount(writes: Writes, rows: ReaderAnnotation[]): () => InkUndo {
  let undo: InkUndo | null = null;
  function Probe() {
    undo = useInkUndo(writes, rows);
    return null;
  }
  act(() => {
    create(createElement(Probe));
  });
  return () => undo!;
}

function fakeWrites(ok: boolean, log: string[] = []): Writes {
  return {
    persistDraft: async (d: NewReaderAnnotation) => {
      log.push(`create:${d.id}`);
      return ok ? ann(d.id ?? "new") : null;
    },
    removeLocal: async (id: string) => {
      log.push(`remove:${id}`);
      return ok;
    },
    saveAnchor: async (a: ReaderAnnotation) => {
      log.push(`anchor:${a.id}`);
      return ok;
    },
  };
}

test("a failed delete leaves nothing to undo (23-01)", async () => {
  const get = mount(fakeWrites(false), [ann("a")]);
  await act(async () => {
    await get().removeLocal("a");
  });
  assert.equal(get().canUndo, false);
});

test("a failed move leaves nothing to undo (23-01)", async () => {
  const a = ann("a");
  const get = mount(fakeWrites(false), [a]);
  await act(async () => {
    await get().saveAnchor(a, a.anchor);
  });
  assert.equal(get().canUndo, false);
});

test("a delete that landed can be undone", async () => {
  const get = mount(fakeWrites(true), [ann("a")]);
  await act(async () => {
    await get().removeLocal("a");
  });
  assert.equal(get().canUndo, true);
});

test("a lasso delete is one undo step that brings every mark back (23-16)", async () => {
  const log: string[] = [];
  const get = mount(fakeWrites(true, log), [ann("a"), ann("b"), ann("c")]);
  await act(async () => {
    await get().removeMany(["a", "b", "c"]);
  });
  assert.deepEqual(log, ["remove:a", "remove:b", "remove:c"]);
  log.length = 0;
  await act(async () => {
    await get().undo();
  });
  assert.deepEqual(log.sort(), ["create:a", "create:b", "create:c"]);
  assert.equal(get().canUndo, false);
  assert.equal(get().canRedo, true);
});

test("a lasso delete records only the marks that were removed", async () => {
  const log: string[] = [];
  const writes = fakeWrites(true, log);
  writes.removeLocal = async (id) => {
    log.push(`remove:${id}`);
    return id !== "b";
  };
  const get = mount(writes, [ann("a"), ann("b")]);
  await act(async () => {
    await get().removeMany(["a", "b"]);
  });
  log.length = 0;
  await act(async () => {
    await get().undo();
  });
  assert.deepEqual(log, ["create:a"]);
});

test("a lasso delete where nothing landed leaves nothing to undo", async () => {
  const get = mount(fakeWrites(false), [ann("a"), ann("b")]);
  await act(async () => {
    await get().removeMany(["a", "b"]);
  });
  assert.equal(get().canUndo, false);
});

test("removeLocal reports failure and keeps its identity across selection changes (23-01, 23-02)", async () => {
  const seen: AnnotationActions[] = [];
  let rows: ReaderAnnotation[] = [ann("a")];
  const onAnnotationsChange = (next: ReaderAnnotation[] | ((p: ReaderAnnotation[]) => ReaderAnnotation[])) => {
    rows = typeof next === "function" ? next(rows) : next;
  };
  let selection: string | null = "a";
  const setSelectedAnnId = (u: string | null | ((p: string | null) => string | null)) => {
    selection = typeof u === "function" ? u(selection) : u;
  };
  function Probe({ selected }: { selected: string | null }) {
    void selected;
    seen.push(
      useAnnotationActions({
        paperId: "paper-1",
        onAnnotationsChange,
        onActivity: undefined,
        applyPin: () => {},
        setSelectedAnnId,
        clearPendingCreate: () => {},
      }),
    );
    return null;
  }
  let root: ReturnType<typeof create> | null = null;
  act(() => {
    root = create(createElement(Probe, { selected: null }));
  });
  act(() => {
    root!.update(createElement(Probe, { selected: "a" }));
  });
  assert.equal(seen[0]!.removeLocal, seen[seen.length - 1]!.removeLocal);
  // No container in a test: the write fails, rolls back and says so.
  let ok: boolean | undefined;
  await act(async () => {
    ok = await seen[seen.length - 1]!.removeLocal("a");
  });
  assert.equal(ok, false);
  assert.deepEqual(rows.map((r) => r.id), ["a"]);
  // The deleted mark was selected: the selection clears.
  assert.equal(selection, null);
});
test("Delete then undo brings the mark back under its own id (D18, DA-112)", async () => {
  const log: string[] = [];
  const get = mount(fakeWrites(true, log), [ann("a")]);
  await act(async () => {
    await get().removeLocal("a");
  });
  await act(async () => {
    await get().undo();
  });
  assert.deepEqual(log, ["remove:a", "create:a"]);
});

test("a colour or comment edit is undone and redone (D18, DA-112)", async () => {
  const patches: [string, object][] = [];
  const writes = {
    ...fakeWrites(true),
    updateLocal: async (id: string, patch: object) => {
      patches.push([id, patch]);
    },
  };
  const a = ann("a");
  let undo: InkUndo | null = null;
  function Probe() {
    undo = useInkUndo(writes, [a]);
    return null;
  }
  act(() => {
    create(createElement(Probe));
  });
  await act(async () => {
    await undo!.updateLocal("a", { color: "#66ff66", comment: "why" });
  });
  assert.equal(undo!.canUndo, true);
  await act(async () => {
    await undo!.undo();
  });
  await act(async () => {
    await undo!.redo();
  });
  assert.deepEqual(patches, [
    ["a", { color: "#66ff66", comment: "why" }],
    ["a", { color: "#ff6666", comment: "" }],
    ["a", { color: "#66ff66", comment: "why" }],
  ]);
});

test("an edit of an unknown mark records nothing", async () => {
  const writes = { ...fakeWrites(true), updateLocal: async () => {} };
  let undo: InkUndo | null = null;
  function Probe() {
    undo = useInkUndo(writes, []);
    return null;
  }
  act(() => {
    create(createElement(Probe));
  });
  await act(async () => {
    await undo!.updateLocal("ghost", { color: "#000000" });
  });
  assert.equal(undo!.canUndo, false);
});

test("the reader edits marks through the undo stack, never the raw writes (DA-112)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../ui/pdf-reader/pdf-reader.tsx", import.meta.url), "utf8");
  const raw = /const \{([^}]*)\} = actions;/.exec(src)?.[1] ?? "";
  for (const write of ["updateLocal", "removeLocal", "persistDraft", "saveAnchor"]) {
    assert.doesNotMatch(raw, new RegExp(`\b${write}\b`), `${write} taken from the raw actions`);
  }
  assert.match(src, /\{[^}]*updateLocal[^}]*\} = inkUndo;/);
});

/** Writes that wait until `release` is called, to see what runs at once. */
function heldWrites(log: string[]) {
  const waiting: (() => void)[] = [];
  const hold = () => new Promise<void>((r) => waiting.push(r));
  const writes: Writes = {
    persistDraft: async (d: NewReaderAnnotation) => {
      log.push(`create:${d.id}`);
      await hold();
      return ann(d.id ?? "new");
    },
    removeLocal: async (id: string) => {
      log.push(`remove:${id}`);
      await hold();
      return true;
    },
    saveAnchor: async () => true,
  };
  const release = async () => {
    await new Promise((r) => setTimeout(r, 0));
    while (waiting.length > 0) {
      for (const r of waiting.splice(0)) r();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { writes, release };
}

test("a lasso delete sends every delete at once, not one after another (I17)", async () => {
  const log: string[] = [];
  const { writes, release } = heldWrites(log);
  const get = mount(writes, [ann("a"), ann("b"), ann("c")]);
  let done: Promise<void> | null = null;
  act(() => {
    done = get().removeMany(["a", "b", "c"]);
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(log, ["remove:a", "remove:b", "remove:c"], "all three in flight");
  await act(async () => {
    await release();
    await done;
  });
  log.length = 0;
  let undone: Promise<void> | null = null;
  act(() => {
    undone = get().undo();
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(log, ["create:a", "create:b", "create:c"], "undo brings all back at once");
  await act(async () => {
    await release();
    await undone;
  });
  assert.equal(get().canRedo, true);
});

test("a second Ctrl+Z while the first is landing is queued, not dropped (I18)", async () => {
  const log: string[] = [];
  const { writes, release } = heldWrites(log);
  const get = mount(writes, [ann("a"), ann("b")]);
  for (const id of ["a", "b"]) {
    let p: Promise<unknown> | null = null;
    act(() => {
      p = get().removeLocal(id);
    });
    await act(async () => {
      await release();
      await p;
    });
  }
  log.length = 0;
  let first: Promise<void> | null = null;
  let second: Promise<void> | null = null;
  act(() => {
    first = get().undo();
    second = get().undo();
  });
  await act(async () => {
    await release();
    await first;
    await release();
    await second;
  });
  assert.deepEqual(log, ["create:b", "create:a"]);
  assert.equal(get().canUndo, false);
  assert.equal(get().canRedo, true);
});
