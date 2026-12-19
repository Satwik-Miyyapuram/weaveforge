import assert from "node:assert/strict";
import test from "node:test";

import { BUILTIN_FILE_EXTENSIONS, type FileViewContribution, fileExtensions, fileViewFor } from "../lib/file-views";

const view = (id: string): FileViewContribution => ({ id, label: id, component: () => null });

test("a vault file opens in the view registered for its extension", () => {
  const views = [view(".canvas"), view(".base")];
  assert.equal(fileViewFor({ kind: "vault_page", path: "notes/Plan.base" }, views)?.id, ".base");
  assert.equal(fileViewFor({ kind: "vault_page", path: "notes/Board.canvas" }, views)?.id, ".canvas");
});

test("the extension matches case-insensitively", () => {
  assert.equal(fileViewFor({ kind: "vault_page", path: "notes/Board.CANVAS" }, [view(".canvas")])?.id, ".canvas");
});

test("a note, or a file of another kind, has no file view", () => {
  const views = [view(".canvas")];
  assert.equal(fileViewFor({ kind: "vault_page", path: "notes/A.note.md" }, views), undefined);
  assert.equal(fileViewFor({ kind: "paper", path: "papers/x.canvas" }, views), undefined);
});

test("the note repo lists the built-in raw files and every registered extension, once each", () => {
  assert.deepEqual([...BUILTIN_FILE_EXTENSIONS].sort(), [".base", ".canvas"]);
  assert.deepEqual(fileExtensions([view(".canvas"), view(".mmd")]).sort(), [".base", ".canvas", ".mmd"]);
});

test("a raw file's extension is found case-insensitively; notes have none", async () => {
  const { rawFileExtension } = await import("../lib/file-views");
  assert.equal(rawFileExtension("notes/Board.canvas"), ".canvas");
  assert.equal(rawFileExtension("notes/Reading.BASE"), ".base");
  assert.equal(rawFileExtension("notes/x.note.md"), undefined);
  assert.equal(rawFileExtension("notes/song.abc", [".abc"]), ".abc");
});
