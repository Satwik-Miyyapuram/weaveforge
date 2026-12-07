/**
 * Closing or quitting the desktop app waits for the page's writes. The shell
 * runs its flush script; the page fires `pagehide` (the editors start their
 * last writes), waits while any registered probe says a write is still on its
 * way, at most CLOSE_FLUSH_CAP_MS, and then tells the shell it may close.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { CLOSE_FLUSH_CAP_MS, flushForClose, flushWhenHidden, holdCloseWhile, leaveAfterFlush } from "../close-flush";

const shell = readFileSync(new URL("../../../../../shell/src/close_flush.rs", import.meta.url), "utf8");
const menu = readFileSync(new URL("../../../../../shell/src/menu.rs", import.meta.url), "utf8");

/** A clock the waits advance, so no test sleeps for real. */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      await Promise.resolve();
    },
  };
}

test("pagehide is fired and the flush ends once no write is on its way", async () => {
  const win = new EventTarget();
  const clock = fakeClock();
  let writing = false;
  win.addEventListener("pagehide", () => {
    writing = true;
  });
  const stop = holdCloseWhile(() => writing, undefined);
  let polls = 0;
  const done = flushForClose(win, {
    ...clock,
    sleep: async (ms: number) => {
      polls += 1;
      if (polls === 3) writing = false;
      await clock.sleep(ms);
    },
  });
  await done;
  assert.equal(writing, false);
  assert.ok(polls >= 3, "it waited for the write");
  assert.ok(clock.now() < CLOSE_FLUSH_CAP_MS);
  stop();
});

test("a write that never lands holds the close only up to the cap", async () => {
  const clock = fakeClock();
  const stop = holdCloseWhile(() => true, undefined);
  await flushForClose(new EventTarget(), clock);
  assert.ok(clock.now() >= CLOSE_FLUSH_CAP_MS);
  assert.ok(clock.now() < CLOSE_FLUSH_CAP_MS + 100);
  stop();
});

test("a stopped probe is not waited for", async () => {
  const clock = fakeClock();
  const stop = holdCloseWhile(() => true, undefined);
  stop();
  await flushForClose(new EventTarget(), clock);
  assert.ok(clock.now() < 100);
});

test("a probe that throws does not hold the close", async () => {
  const clock = fakeClock();
  const stop = holdCloseWhile(() => {
    throw new Error("gone");
  }, undefined);
  await flushForClose(new EventTarget(), clock);
  assert.ok(clock.now() < 100);
  stop();
});

test("holding a close installs the page's answer to the shell's flush", () => {
  const win = new EventTarget() as EventTarget & { __wfFlushForClose?: () => Promise<void> };
  const stop = holdCloseWhile(() => false, win);
  assert.equal(typeof win.__wfFlushForClose, "function");
  stop();
});

/** The shell's flush script, run against a fake page. */
function runShellScript(page: { __wfFlushForClose?: () => Promise<void> }) {
  const script = /const FLUSH_SCRIPT: &str =\s*"([^"]*)";/.exec(shell)?.[1];
  assert.ok(script, "close_flush.rs defines FLUSH_SCRIPT");
  const events: string[] = [];
  const internals = {
    invoke: async (cmd: string, args: { event: string }) => {
      events.push(`${cmd} ${args.event}`);
    },
  };
  const dispatchEvent = (e: Event) => {
    events.push(e.type);
    return true;
  };
  const run = new Function("__wfFlushForClose", "dispatchEvent", "__TAURI_INTERNALS__", `return ${script};`);
  return { events, done: run(page.__wfFlushForClose, dispatchEvent, internals) as Promise<unknown> };
}

test("the shell's script tells the shell once the page's flush is done", async () => {
  let release: () => void = () => {};
  const page = { __wfFlushForClose: () => new Promise<void>((r) => (release = r)) };
  const { events, done } = runShellScript(page);
  await Promise.resolve();
  assert.deepEqual(events, [], "no answer while the page still writes");
  release();
  await done;
  assert.deepEqual(events, ["plugin:event|emit wf://close-flushed"]);
  assert.match(shell, /const FLUSHED: &str = "wf:\/\/close-flushed";/);
});

test("a page without the hook still gets pagehide and answers at once", async () => {
  const { events, done } = runShellScript({});
  await done;
  assert.deepEqual(events, ["pagehide", "plugin:event|emit wf://close-flushed"]);
});

test("a failing flush still answers, so the close is never stuck on it", async () => {
  const { events, done } = runShellScript({ __wfFlushForClose: () => Promise.reject(new Error("x")) });
  await done;
  assert.deepEqual(events, ["plugin:event|emit wf://close-flushed"]);
});

test("the editors register what their close waits for", () => {
  const src = (p: string) => readFileSync(new URL(`../../../features/${p}`, import.meta.url), "utf8");
  assert.match(src("ink/ui/use-ink-note-store.ts"), /holdCloseWhile\(\(\) => getInkSaveStatus\(\)\.pending > 0\)/);
  assert.match(src("collab/application/parts.ts"), /holdCloseWhile\(\(\) => saver\.busy\(\)/);
  assert.match(src("canvas/ui/canvas-editor.tsx"), /holdCloseWhile\(\(\) => saver\.busy\(\)\)/);
  assert.match(src("workspace/ui/workspace-settings-sync.tsx"), /holdCloseWhile\(\(\) => workspaceSettings\.busy\(\)\)/);
});

/** A document stand-in whose visibility the test sets. */
function fakeDoc() {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as string });
  const hide = (state = "hidden") => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return { doc, hide };
}

test("an app sent to the background writes now (Android may kill it there, with no pagehide)", () => {
  const { doc, hide } = fakeDoc();
  let flushed = 0;
  const stop = flushWhenHidden(() => void flushed++, doc);
  hide("visible");
  assert.equal(flushed, 0, "coming back to the front is not a flush");
  hide();
  assert.equal(flushed, 1);
  stop();
  hide();
  assert.equal(flushed, 1, "a stopped editor stops listening");
});

test("a window that loses focus writes now (Windows shutdown fires no pagehide or hide)", () => {
  const { doc } = fakeDoc();
  const win = new EventTarget();
  let flushed = 0;
  const stop = flushWhenHidden(() => void flushed++, doc, win);
  win.dispatchEvent(new Event("blur"));
  assert.equal(flushed, 1);
  stop();
  win.dispatchEvent(new Event("blur"));
  assert.equal(flushed, 1, "a stopped editor stops listening");
});

test("no document (server render) is a no-op", () => {
  const stop = flushWhenHidden(() => assert.fail("must not flush"), undefined);
  stop();
});

test("the editors also write when the app goes to the background", () => {
  const src = (p: string) => readFileSync(new URL(`../../../features/${p}`, import.meta.url), "utf8");
  assert.match(src("ink/ui/use-ink-note-store.ts"), /flushWhenHidden\(/);
  assert.match(src("collab/application/parts.ts"), /flushWhenHidden\(/);
  assert.match(src("canvas/ui/canvas-editor.tsx"), /flushWhenHidden\(/);
});
/*
 * A reload or a page change is a close too: the writes the editors start on
 * `pagehide` are cut off with the page. So the page waits for them first.
 */

test("leaving the page waits for the writes, then goes", async () => {
  const win = new EventTarget() as EventTarget & { __wfFlushForClose?: () => Promise<void> };
  let release: () => void = () => {};
  win.__wfFlushForClose = () => new Promise<void>((r) => (release = r));
  let went = 0;
  const done = leaveAfterFlush(() => void went++, win);
  await Promise.resolve();
  assert.equal(went, 0, "not while a write is on its way");
  release();
  await done;
  assert.equal(went, 1);
});

test("leaving goes at once with no editor open, and after a failed flush", async () => {
  let went = 0;
  await leaveAfterFlush(() => void went++, new EventTarget());
  const failing = Object.assign(new EventTarget(), { __wfFlushForClose: () => Promise.reject(new Error("x")) });
  await leaveAfterFlush(() => void went++, failing);
  assert.equal(went, 2);
});

/** A window stand-in whose reload the test counts. */
function fakeWindow() {
  const win = Object.assign(new EventTarget(), {
    reloads: 0,
    location: { reload: () => void win.reloads++ },
  }) as EventTarget & { reloads: number; location: { reload: () => void }; __wfFlushForClose?: () => Promise<void> };
  return win;
}

function press(win: EventTarget, init: KeyboardEventInit): Event {
  const e = Object.assign(new Event("keydown", { cancelable: true }), { ctrlKey: false, metaKey: false, shiftKey: false, ...init });
  win.dispatchEvent(e);
  return e;
}

test("F5 or Ctrl+R with a write on its way flushes first, then reloads", async () => {
  for (const key of [{ key: "F5" }, { key: "r", ctrlKey: true }, { key: "R", ctrlKey: true, shiftKey: true }, { key: "r", metaKey: true }]) {
    const win = fakeWindow();
    let writing = true;
    win.addEventListener("pagehide", () => {
      setTimeout(() => (writing = false), 30);
    });
    const stop = holdCloseWhile(() => writing, win);
    const e = press(win, key);
    assert.equal(e.defaultPrevented, true, `${key.key} is held`);
    assert.equal(win.reloads, 0, "not before the write lands");
    for (let i = 0; i < 100 && win.reloads === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(writing, false);
    assert.equal(win.reloads, 1);
    stop();
  }
});

test("a reload with nothing on its way still goes, and a plain r is typing", async () => {
  const win = fakeWindow();
  const stop = holdCloseWhile(() => false, win);
  assert.equal(press(win, { key: "r" }).defaultPrevented, false, "a plain r is typing");
  assert.equal(press(win, { key: "F5" }).defaultPrevented, true);
  for (let i = 0; i < 50 && win.reloads === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(win.reloads, 1);
  stop();
});

test("the shell's Reload menu item flushes before it reloads", async () => {
  const script = /const RELOAD_SCRIPT: &str =\s*"([^"]*)";/.exec(menu)?.[1];
  assert.ok(script, "menu.rs defines RELOAD_SCRIPT");
  assert.match(menu, /MenuRole::Reload => \{\s*let _ = self\.window\.eval\(RELOAD_SCRIPT\);/);
  const run = (flush?: () => Promise<void>) => {
    const events: string[] = [];
    const location = { reload: () => void events.push("reload") };
    const done = new Function("__wfFlushForClose", "location", `return ${script};`)(flush, location) as Promise<unknown>;
    return { events, done };
  };
  let release: () => void = () => {};
  const held = run(() => new Promise<void>((r) => (release = r)));
  await Promise.resolve();
  assert.deepEqual(held.events, [], "no reload while the page still writes");
  release();
  await held.done;
  assert.deepEqual(held.events, ["reload"]);
  const bare = run(undefined);
  await bare.done;
  assert.deepEqual(bare.events, ["reload"], "a page without the hook reloads at once");
  const failing = run(() => Promise.reject(new Error("x")));
  await failing.done;
  assert.deepEqual(failing.events, ["reload"], "a failed flush never blocks the reload");
});

test("the app's own page changes wait for the writes", () => {
  const src = (p: string) => readFileSync(new URL(`../../../features/${p}`, import.meta.url), "utf8");
  assert.match(src("reader/ui/pdf-reader/pdf-reader.tsx"), /leaveAfterFlush\(\(\) => window\.location\.assign\(/);
  assert.match(src("auth/ui/auth-provider.tsx"), /leaveAfterFlush\(\(\) => window\.location\.reload\(\)\)/);
  // An error screen unmounts the editors, which start their last write; its Reload must not cut it off.
  for (const page of ["route-error.tsx", "global-error.tsx"]) {
    const text = readFileSync(new URL(`../../../app/${page}`, import.meta.url), "utf8");
    assert.match(text, /leaveAfterFlush\(\(\) => window\.location\.reload\(\)\)/, page);
    assert.doesNotMatch(text, /onClick=\{\(\) => window\.location\.reload\(\)\}/, page);
  }
});
