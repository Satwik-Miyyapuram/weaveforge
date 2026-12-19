/** The note header counts the body this editor stored, not the list's older copy. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { headerBody } from "../ui/vault-screen/note-header-body";

test("a body stored over the list's copy is the one counted", () => {
  assert.equal(headerBody("n1", "", { pageId: "n1", over: "", body: "two words" }), "two words");
});

test("with nothing stored the list's body is counted", () => {
  assert.equal(headerBody("n1", "listed", null), "listed");
});

test("once the list reloads, its body is counted", () => {
  assert.equal(headerBody("n1", "two words", { pageId: "n1", over: "", body: "two words" }), "two words");
  // An outside edit the list picked up after the save wins over the older stored body.
  assert.equal(headerBody("n1", "theirs now", { pageId: "n1", over: "", body: "mine" }), "theirs now");
});

test("a body stored for another note is never counted", () => {
  assert.equal(headerBody("n2", "", { pageId: "n1", over: "", body: "other note" }), "");
});

test("the note editor counts words, tags and links from the header body", () => {
  const src = readFileSync(fileURLToPath(new URL("../ui/vault-screen/page-editor.tsx", import.meta.url)), "utf8");
  assert.match(src, /headerBody\(page\.id, page\.body, lastStored\)/);
  assert.match(src, /const words = wordCount\(headerText\)/);
  assert.match(src, /extractHashtags\(headerText\)/);
  assert.match(src, /headerText\.matchAll\(/);
});
