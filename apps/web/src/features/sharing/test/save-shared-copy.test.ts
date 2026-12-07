/**
 * 0.9.12 files sharing: a person a note is shared with can keep their own copy
 * of it as a note in their workspace. Titles are unique, so a taken title gets
 * "(copy)", then "(copy 2)", and so on.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { VaultPageValidationError } from "@weaveforge/core";
import { saveSharedCopy } from "../application/save-shared-copy";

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
