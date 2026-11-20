/** The toast a refused clipboard read shows: the same words for every paste command. */
import assert from "node:assert/strict";
import test from "node:test";
import { CLIPBOARD_BLOCKED_MESSAGE } from "@/components/markdown/markdown-paste-cleanup";

test("a refused clipboard read tells the writer to use Ctrl+V", () => {
  assert.equal(CLIPBOARD_BLOCKED_MESSAGE, "Clipboard blocked; use Ctrl+V");
});
