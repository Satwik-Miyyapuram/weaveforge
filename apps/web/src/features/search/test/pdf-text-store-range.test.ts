import { test, afterEach, before } from "node:test";
import assert from "node:assert/strict";

import { clearPdfTexts, loadPdfTexts, storedPdfTextIds } from "../infrastructure/parts-2";
import { closeAppDb } from "@/lib/cache/parts-1";
import { loadTestCore } from "@/lib/test/load-test-core";

interface Range {
  lower: string;
  upper: string;
}

/**
 * An IndexedDB with just enough cursor support for the pdf text store, counting
 * every row a cursor steps onto. The count is what 27-06 is about: a project's
 * load must not walk other projects' documents.
 */
function installCursorDb(keys: string[]) {
  const rows = new Map<string, unknown>(keys.map((k) => [k, { paperId: k.split("|")[1], pages: [] }]));
  let visited = 0;
  let cursors = 0;
  const later = (fn: () => void) => setTimeout(fn, 0);

  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    onversionchange: null,
    onclose: null,
    transaction() {
      const tx = {
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        error: null,
        objectStore: () => store,
      };
      let pendingKeys = 0;
      const store = {
        openCursor(range?: Range) {
          cursors += 1;
          const inRange = [...rows.keys()]
            .sort()
            .filter((k) => !range || (k >= range.lower && k <= range.upper));
          const req = { result: null as unknown, onsuccess: null as (() => void) | null };
          let i = 0;
          const step = () =>
            later(() => {
              const k = inRange[i];
              if (k === undefined) {
                req.result = null;
                req.onsuccess?.();
                later(() => tx.oncomplete?.());
                return;
              }
              visited += 1;
              req.result = {
                key: k,
                value: rows.get(k),
                continue: () => {
                  i += 1;
                  step();
                },
                delete: () => rows.delete(k),
              };
              req.onsuccess?.();
            });
          step();
          return req;
        },
        getAll(range?: Range) {
          const req = { result: [] as unknown[], onsuccess: null as (() => void) | null };
          later(() => {
            const inRange = [...rows.keys()].sort().filter((k) => !range || (k >= range.lower && k <= range.upper));
            visited += inRange.length;
            req.result = inRange.map((k) => rows.get(k));
            req.onsuccess?.();
            later(() => tx.oncomplete?.());
          });
          return req;
        },
        getKey(key: string) {
          const req = { result: undefined as unknown, onsuccess: null as (() => void) | null };
          pendingKeys += 1;
          later(() => {
            req.result = rows.has(key) ? key : undefined;
            req.onsuccess?.();
            // The transaction ends once its last key lookup has answered.
            if (--pendingKeys === 0) later(() => tx.oncomplete?.());
          });
          return req;
        },
        clear() {
          rows.clear();
          later(() => tx.oncomplete?.());
        },
      };
      return tx;
    },
  };

  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open() {
        const req = { result: db, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null };
        later(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    },
  });
  Object.defineProperty(globalThis, "IDBKeyRange", {
    configurable: true,
    value: { bound: (lower: string, upper: string): Range => ({ lower, upper }) },
  });
  return { rows, visited: () => visited, cursors: () => cursors };
}

before(async () => {
  await loadTestCore();
});

afterEach(() => {
  closeAppDb();
  Reflect.deleteProperty(globalThis, "indexedDB");
  Reflect.deleteProperty(globalThis, "IDBKeyRange");
});

const KEYS = ["p1|a", "p1|b", "p10|c", "p2|d", "p2|e", "p2|f", "-|g"];

test("loadPdfTexts reads only the project's own rows (27-06)", async () => {
  const fake = installCursorDb(KEYS);
  const out = await loadPdfTexts("p1");
  assert.deepEqual(out.map((s) => s.paperId).sort(), ["a", "b"]);
  assert.equal(fake.visited(), 2);
});

test("loadPdfTexts reads in one request, skips the hash rows and opens no cursor", async () => {
  const fake = installCursorDb(KEYS);
  // A text's hash shares its range as a plain string (`hashKey`).
  fake.rows.set("p1|a\u0000hash", "h1");
  const out = await loadPdfTexts("p1");
  assert.deepEqual(out.map((s) => s.paperId).sort(), ["a", "b"]);
  // A reload landing between cursor steps kept the old page alive (memory audit 2026-12-17).
  assert.equal(fake.cursors(), 0);
});

test("loadPdfTexts with no project reads only the '-' rows (27-06)", async () => {
  const fake = installCursorDb(KEYS);
  const out = await loadPdfTexts(null);
  assert.deepEqual(out.map((s) => s.paperId), ["g"]);
  assert.equal(fake.visited(), 1);
});

test("clearPdfTexts deletes only the project's rows and walks no others (27-06)", async () => {
  const fake = installCursorDb(KEYS);
  await clearPdfTexts("p2");
  assert.deepEqual([...fake.rows.keys()].sort(), ["-|g", "p10|c", "p1|a", "p1|b"]);
  assert.equal(fake.visited(), 3);
});

test("storedPdfTextIds answers from keys alone and reads no stored text", async () => {
  const fake = installCursorDb(KEYS);
  const ids = await storedPdfTextIds("p1", ["a", "b", "c", "z"]);
  assert.deepEqual([...ids].sort(), ["a", "b"]);
  assert.equal(fake.visited(), 0);
});
