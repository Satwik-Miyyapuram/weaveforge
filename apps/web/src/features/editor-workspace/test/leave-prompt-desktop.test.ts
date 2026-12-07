/**
 * The desktop shell's WebView shows no "leave this page?" dialog: asking for
 * one there freezes the page for good, and the save the prompt guarded never
 * lands. So the shell never asks; its own close waits on the writes instead
 * (`holdCloseWhile`). A browser still asks.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";

import { renderHook } from "@/lib/test/react-harness";
import { useSaveState } from "../ui/use-save-state";

const g = globalThis as { window?: unknown };
const saved = g.window;
after(() => {
  g.window = saved;
});

/** A window with or without the desktop bridge; returns whether leaving was held. */
async function leaveWhileDirty(inShell: boolean): Promise<boolean> {
  const win = new EventTarget() as EventTarget & { weaveforge?: unknown };
  if (inShell) win.weaveforge = { fetchTitle() {} };
  g.window = win;
  const h = await renderHook(() => useSaveState(), undefined);
  h.current.setDirty(true);
  await h.flush();
  const event = new Event("beforeunload", { cancelable: true }) as Event & { returnValue?: unknown };
  win.dispatchEvent(event);
  await h.unmount();
  return event.defaultPrevented;
}

test("a browser asks before leaving with unsaved work", async () => {
  assert.equal(await leaveWhileDirty(false), true);
});

test("the desktop shell never asks: its WebView would freeze on the dialog", async () => {
  assert.equal(await leaveWhileDirty(true), false);
});
