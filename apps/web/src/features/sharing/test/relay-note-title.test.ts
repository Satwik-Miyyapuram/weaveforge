/**
 * Cached titles of received relay notes: a title is remembered per browser once a
 * note is opened, and pruned when the note is no longer received. Unrelated keys in
 * the same storage are never touched.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  cachedNoteTitle,
  pruneNoteTitles,
  rememberNoteTitle,
  UNOPENED_NOTE_TITLE,
} from "../infrastructure/relay-note-title";

/** Runs `run` with a Map-backed `window.localStorage`, restoring `window` afterwards. */
function withStorage(run: (store: Map<string, string>) => void) {
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const g = globalThis as { window?: unknown };
  const before = g.window;
  g.window = { localStorage: storage };
  try {
    run(store);
  } finally {
    g.window = before;
  }
}

test("pruning drops cached titles of notes no longer received, keeps the rest and unrelated keys", () => {
  withStorage((store) => {
    rememberNoteTitle("key-a", "Alpha");
    rememberNoteTitle("key-b", "Beta");
    store.set("unrelated.setting", "kept");

    pruneNoteTitles(new Set(["key-a"]));

    assert.equal(cachedNoteTitle("key-a"), "Alpha");
    assert.equal(cachedNoteTitle("key-b"), UNOPENED_NOTE_TITLE);
    assert.equal(store.get("unrelated.setting"), "kept");
  });
});

test("pruning with nothing received removes every cached note title", () => {
  withStorage((store) => {
    rememberNoteTitle("key-a", "Alpha");
    pruneNoteTitles(new Set());
    assert.equal([...store.keys()].some((k) => k.startsWith("wf.sharedNoteTitle.")), false);
  });
});

test("pruning with blocked storage does nothing and does not throw", () => {
  const g = globalThis as { window?: unknown };
  const before = g.window;
  g.window = {
    get localStorage(): never {
      throw new Error("blocked");
    },
  };
  try {
    assert.doesNotThrow(() => pruneNoteTitles(new Set()));
  } finally {
    g.window = before;
  }
});

test("an unopened item can take its own generic title (a paper is not a 'Shared note')", () => {
  withStorage(() => {
    assert.equal(cachedNoteTitle("pap-a", "Shared paper"), "Shared paper");
    rememberNoteTitle("pap-a", "MT Paper");
    assert.equal(cachedNoteTitle("pap-a", "Shared paper"), "MT Paper");
  });
});
