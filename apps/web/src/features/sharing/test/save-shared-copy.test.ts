/**
 * 0.9.12 files sharing: a person a note is shared with can keep their own copy
 * of it as a note in their workspace. Titles are unique, so a taken title gets
 * "(copy)", then "(copy 2)", and so on.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { VaultPageValidationError } from "@weaveforge/core";
import { saveCopyFailure, saveSharedCopy } from "../application/save-shared-copy";
import { NoActiveProjectError, NO_ACTIVE_PROJECT_MESSAGE } from "@/backend/providers/files/active-project-folder";

function workspace(taken: string[]) {
  const added: { title: string; body?: string }[] = [];
  const titles = new Set(taken);
  const add = async (input: { title: string; body?: string }) => {
    if (titles.has(input.title)) throw new VaultPageValidationError(`A note titled “${input.title}” already exists.`);
    titles.add(input.title);
    added.push(input);
    return { id: `${input.title}.md` };
  };
  return { added, add };
}

test("the copy is a new note titled after the shared note, with its text", async () => {
  const w = workspace([]);
  assert.equal(await saveSharedCopy({ add: w.add }, "Idea", "# Idea\nbody"), "Idea.md");
  assert.deepEqual(w.added, [{ title: "Idea", body: "# Idea\nbody" }]);
});

test("a title already in the workspace gets (copy), then (copy 2)", async () => {
  const w = workspace(["Idea", "Idea (copy)"]);
  assert.equal(await saveSharedCopy({ add: w.add }, "Idea", "x"), "Idea (copy 2).md");
});

test("a blank title falls back to Shared note", async () => {
  const w = workspace([]);
  await saveSharedCopy({ add: w.add }, "  ", "x");
  assert.equal(w.added[0]!.title, "Shared note");
});

test("any other failure is not retried", async () => {
  let calls = 0;
  const add = async () => {
    calls += 1;
    throw new Error("disk full");
  };
  await assert.rejects(saveSharedCopy({ add }, "Idea", "x"), /disk full/);
  assert.equal(calls, 1);
});

test("no project open says what to do, not the folder layout", () => {
  // A web user without GitHub can open a shared note but has no workspace yet.
  for (const error of [new NoActiveProjectError(), new Error(NO_ACTIVE_PROJECT_MESSAGE)]) {
    const text = saveCopyFailure(error);
    assert.match(text, /Open a project to save a copy/);
    assert.match(text, /connect GitHub in Settings/);
    assert.doesNotMatch(text, /subfolder/);
  }
  assert.equal(saveCopyFailure(new Error("disk full")), "Could not save a copy: disk full");
  assert.equal(saveCopyFailure("boom"), "Could not save a copy: boom");
});

test("the shared note shows that message", async () => {
  const { readFileSync } = await import("node:fs");
  const ui = readFileSync(new URL("../ui/relay-shared-note.tsx", import.meta.url), "utf8");
  assert.match(ui, /message: saveCopyFailure\(error\)/);
});

test("a shared note reads without its template's leftovers, and the copy keeps the whole text", async () => {
  const { readFileSync } = await import("node:fs");
  const ui = readFileSync(new URL("../ui/relay-shared-note.tsx", import.meta.url), "utf8");
  assert.match(ui, /<Markdown>\{readyCore\(\)\.readableMarkdown\(state\.text\)\}<\/Markdown>/);
  assert.match(ui, /saveCopy\(state\.text\)/);
});
