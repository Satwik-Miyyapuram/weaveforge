import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { folderChangedMessage, noteFolderChanges } from "../ui/folder-change-note";

test("an auto-apply is said as a toast with the file names, until stopped", () => {
  let heard: ((count: number, paths: readonly string[]) => void) | null = null;
  const shown: string[] = [];
  const stop = noteFolderChanges(
    (listener) => {
      heard = listener;
      return () => {
        heard = null;
      };
    },
    (message) => shown.push(message),
  );
  heard!(1, ["notes/a.md"]);
  heard!(3, ["a.md", "b.md", "c.md"]);
  heard!(5, ["a.md", "b.md", "c.md", "d.md", "e.md"]);
  assert.deepEqual(shown, [
    "Folder changed: notes/a.md reloaded.",
    "Folder changed: a.md, b.md, c.md reloaded.",
    "Folder changed: a.md, b.md, c.md and 2 more reloaded.",
  ]);
  stop();
  assert.equal(heard, null);
});

test("with no names, the message gives the count", () => {
  assert.equal(folderChangedMessage(2), "Folder changed: 2 files reloaded.");
  assert.equal(folderChangedMessage(1), "Folder changed: 1 file reloaded.");
});

test("the app shell mounts the note on every screen", () => {
  const shell = readFileSync(new URL("../../../app/app-shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /<FolderChangeNote \/>/);
});
