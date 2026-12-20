import assert from "node:assert/strict";
import { before, test } from "node:test";

import { forgetOwnWrites, recordOwnWrite } from "@/backend/providers/files/own-writes";
import { getScreenCache, screenCacheKey, setScreenCache } from "@/lib/cache/parts-2";
import { loadTestCore } from "@/lib/test/load-test-core";
import { chooseDesktopFolder, closeFolder, onOutsideEditsTakenIn, onOutsideRemovals } from "../application/workspace-folder";

before(async () => {
  await loadTestCore();
});

/**
 * A shell that reports folder changes and reads files from `texts`; a path in
 * `dirs` is a directory, and any other path is absent.
 */
function fakeShell(texts: Record<string, string>, dirs: readonly string[] = []) {
  let listeners: ((paths: string[]) => void)[] = [];
  const bridge = {
    fetchTitle: () => Promise.resolve(null),
    vaultRoot: () => Promise.resolve({ path: "/vault" }),
    chooseVaultRoot: () => Promise.resolve({ path: "/vault" }),
    writePreference: () => Promise.resolve(),
    readVaultFile: (path: string) => Promise.resolve(texts[path] ?? null),
    statVaultFile: (path: string) =>
      Promise.resolve(
        dirs.includes(path)
          ? { path, kind: "dir" as const, size: 0, modifiedAt: "" }
          : path in texts
            ? { path, kind: "file" as const, size: texts[path]!.length, modifiedAt: "" }
            : null,
      ),
    commitVault: () => Promise.resolve({ commit: null, reason: "Folder history is switched off." }),
    onVaultChange(cb: (paths: string[]) => void) {
      listeners.push(cb);
      return () => {
        listeners = listeners.filter((each) => each !== cb);
      };
    },
  };
  (globalThis as { window?: unknown }).window = { weaveforge: bridge };
  return {
    changed: (paths: string[]) => listeners.forEach((cb) => cb(paths)),
  };
}

async function connect(
  t: { after: (fn: () => void) => void },
  texts: Record<string, string>,
  dirs: readonly string[] = [],
) {
  forgetOwnWrites();
  const shell = fakeShell(texts, dirs);
  t.after(closeFolder);
  assert.deepEqual(await chooseDesktopFolder({ git: false }), { warnings: [] });
  const heard: number[] = [];
  const off = onOutsideEditsTakenIn((n) => heard.push(n));
  t.after(off);
  return { shell, heard };
}

async function waitFor(heard: number[], tries: number) {
  for (let i = 0; i < tries && heard.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("an outside edit is announced once", async (t) => {
  const { shell, heard } = await connect(t, { "notes/outside.md": "edited" });
  shell.changed(["notes/outside.md"]);
  await waitFor(heard, 50);
  assert.deepEqual(heard, [1]);
});

test("an outside edit clears the cached screens, so the next open lists it", async (t) => {
  const { shell, heard } = await connect(t, { "notes/outside.md": "edited" });
  const key = screenCacheKey(null, "vault");
  setScreenCache(key, { flat: [] }, Date.now());
  shell.changed(["notes/outside.md"]);
  await waitFor(heard, 50);
  assert.equal(getScreenCache(key), undefined);
});

test("the app's own write echoing back is not an outside edit", async (t) => {
  const { shell, heard } = await connect(t, { "notes/outside.md": "edited" });
  recordOwnWrite("notes/outside.md", "edited");
  shell.changed(["notes/outside.md"]);
  await waitFor(heard, 10);
  assert.deepEqual(heard, []);
});

test("an edit made after the app's own write is an outside edit", async (t) => {
  const { shell, heard } = await connect(t, { "notes/outside.md": "edited" });
  recordOwnWrite("notes/outside.md", "old");
  shell.changed(["notes/outside.md"]);
  await waitFor(heard, 50);
  assert.deepEqual(heard, [1]);
});

test("an unreadable path (deleted file or directory) is not announced", async (t) => {
  const { shell, heard } = await connect(t, {});
  shell.changed(["notes/gone.md"]);
  await waitFor(heard, 10);
  assert.deepEqual(heard, []);
});

test("an outside removal clears the cached screens, so the next open drops it", async (t) => {
  const { shell } = await connect(t, {});
  const key = screenCacheKey(null, "vault");
  setScreenCache(key, { flat: [] }, Date.now());
  shell.changed(["notes/gone.md"]);
  for (let i = 0; i < 50 && getScreenCache(key) !== undefined; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(getScreenCache(key), undefined);
});

// The shell reports a folder whenever a file in it is added or removed, the
// app's own writes included. Clearing every screen on that made each next open
// a cold load.
test("a folder that is still there is not a removal and keeps the cached screens", async (t) => {
  const { shell, heard } = await connect(t, {}, ["notes", "notes/page.canvas.ink"]);
  const removals: number[] = [];
  t.after(onOutsideRemovals(() => removals.push(1)));
  const key = screenCacheKey(null, "vault");
  setScreenCache(key, { flat: [] }, Date.now());
  shell.changed(["notes", "notes/page.canvas.ink"]);
  await waitFor(removals, 25);
  assert.deepEqual(removals, []);
  assert.deepEqual(heard, []);
  assert.notEqual(getScreenCache(key), undefined);
});

test("a removed file reported beside its folder is still a removal", async (t) => {
  const { shell } = await connect(t, {}, ["notes"]);
  const removals: number[] = [];
  t.after(onOutsideRemovals(() => removals.push(1)));
  shell.changed(["notes", "notes/gone.md"]);
  await waitFor(removals, 50);
  assert.deepEqual(removals, [1]);
});

test("two edited files in one event are announced together", async (t) => {
  const { shell, heard } = await connect(t, { "notes/a.md": "one", "notes/b.md": "two" });
  shell.changed(["notes/a.md", "notes/b.md"]);
  await waitFor(heard, 50);
  assert.deepEqual(heard, [2]);
});

test("a Windows-separator echo of the app's own write is not an outside edit", async (t) => {
  const { shell, heard } = await connect(t, {
    "notes/outside.md": "edited",
    "notes\\outside.md": "edited",
  });
  recordOwnWrite("notes/outside.md", "edited");
  shell.changed(["notes\\outside.md"]);
  await waitFor(heard, 10);
  assert.deepEqual(heard, []);
});

test("a file removed outside the app is heard as a removal, not announced as an edit", async (t) => {
  const { shell, heard } = await connect(t, {});
  const removals: number[] = [];
  t.after(onOutsideRemovals(() => removals.push(1)));
  shell.changed(["notes/gone.md"]);
  await waitFor(removals, 50);
  assert.deepEqual(removals, [1]);
  assert.deepEqual(heard, []);
});
