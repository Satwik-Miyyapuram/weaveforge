import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readyCore } from "@/lib/rust-core";
import {
  OPEN_SEARCH_EVENT,
  PENDING_OPEN_TTL_MS,
  openSearchPalette,
  paletteModeForChord,
  takePendingOpen,
} from "../open-search-palette";

/**
 * The pending search open: a request made before the palette mounted is kept with
 * its mode and replayed on mount. The palette is not mounted here (it is heavy); the
 * replay wiring is asserted from its source instead.
 */

type WindowGlobal = { window?: EventTarget };
const scope = globalThis as WindowGlobal;
const hadWindow = "window" in scope;

let target: EventTarget;

beforeEach(() => {
  target = new EventTarget();
  scope.window = target;
  takePendingOpen();
});

afterEach(() => {
  if (hadWindow) scope.window = target;
  else delete scope.window;
});

function chord(init: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean }) {
  return { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init };
}

test("openSearchPalette dispatches the open event and leaves a pending search open by default", () => {
  let fired = 0;
  target.addEventListener(OPEN_SEARCH_EVENT, () => fired++);
  openSearchPalette();
  assert.equal(fired, 1);
  assert.equal(takePendingOpen(), "search");
});

test("openSearchPalette keeps the requested mode", () => {
  openSearchPalette("commands");
  assert.equal(takePendingOpen(), "commands");
});

test("a pending open is taken once, then cleared", () => {
  openSearchPalette("commands");
  assert.equal(takePendingOpen(), "commands");
  assert.equal(takePendingOpen(), null);
});

test("nothing pending when no open was asked for", () => {
  assert.equal(takePendingOpen(), null);
});

test("a pending open expires when no palette took it in time", () => {
  openSearchPalette("commands");
  assert.equal(takePendingOpen(Date.now() + PENDING_OPEN_TTL_MS + 1), null);
  // Expired and cleared: a later mount gets nothing.
  assert.equal(takePendingOpen(), null);
});

test("a pending open taken within the window still replays", () => {
  openSearchPalette("commands");
  assert.equal(takePendingOpen(Date.now() + PENDING_OPEN_TTL_MS - 100), "commands");
});

test("Ctrl/Cmd+K and Ctrl/Cmd+Shift+F map to search", () => {
  assert.equal(paletteModeForChord(chord({ key: "k", ctrlKey: true })), "search");
  assert.equal(paletteModeForChord(chord({ key: "K", metaKey: true })), "search");
  assert.equal(paletteModeForChord(chord({ key: "F", ctrlKey: true, shiftKey: true })), "search");
  assert.equal(paletteModeForChord(chord({ key: "f", metaKey: true, shiftKey: true })), "search");
});

test("Ctrl/Cmd+Shift+P maps to commands", () => {
  assert.equal(paletteModeForChord(chord({ key: "P", ctrlKey: true, shiftKey: true })), "commands");
  assert.equal(paletteModeForChord(chord({ key: "p", metaKey: true, shiftKey: true })), "commands");
});

test("Alt chords, plain keys, and other chords map to no mode", () => {
  assert.equal(paletteModeForChord(chord({ key: "k", ctrlKey: true, altKey: true })), null);
  assert.equal(paletteModeForChord(chord({ key: "f", ctrlKey: true, shiftKey: true, altKey: true })), null);
  assert.equal(paletteModeForChord(chord({ key: "k" })), null);
  assert.equal(paletteModeForChord(chord({ key: "K", shiftKey: true })), null);
  assert.equal(paletteModeForChord(chord({ key: "p", ctrlKey: true })), null);
  assert.equal(paletteModeForChord(chord({ key: "x", ctrlKey: true, shiftKey: true })), null);
});

test("the palette replays the pending mode on mount and consumes it on event-driven opens", () => {
  const source = readFileSync(join(__dirname, "..", "jump-to-palette.tsx"), "utf8");
  // On the event: take the requested mode (search when none), so a later mount does not replay it.
  assert.match(source, /const onSearch = \(\) => openPalette\(takePendingOpen\(\) \?\? "search"\);/);
  // On mount: replay the request made before the palette existed, in its own mode.
  assert.match(source, /const pending = takePendingOpen\(\);\s*if \(pending\) openPalette\(pending\);/);
});

test("paletteModeForChord agrees with the core's paletteModeFor on every chord", () => {
  const core = readyCore();
  const chords = [
    { key: "k", ctrlKey: true },
    { key: "K", metaKey: true },
    { key: "F", ctrlKey: true, shiftKey: true },
    { key: "f", metaKey: true, shiftKey: true },
    { key: "P", ctrlKey: true, shiftKey: true },
    { key: "p", metaKey: true, shiftKey: true },
    { key: "k", ctrlKey: true, altKey: true },
    { key: "f", ctrlKey: true, shiftKey: true, altKey: true },
    { key: "k" },
    { key: "K", shiftKey: true },
    { key: "p", ctrlKey: true },
    { key: "f", ctrlKey: true },
    { key: "x", ctrlKey: true, shiftKey: true },
  ];
  for (const init of chords) {
    const e = chord(init);
    assert.equal(paletteModeForChord(e), core.paletteModeFor(e), JSON.stringify(init));
  }
});
