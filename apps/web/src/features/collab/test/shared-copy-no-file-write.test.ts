/**
 * 0.9.12 sharing: a shared note is a separate copy on the relay. While the editor shows that
 * copy, nothing is written to the owner's file: not their own typing, not a peer's, and not on
 * close. A change to the file outside the app does not overwrite the shared copy either. The
 * two meet again only through "Bring changes in" or unsharing (a three-way merge).
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";

import { loadTestCore } from "@/lib/test/load-test-core";
import { seedIfEmpty } from "../domain/seed-document";

before(async () => {
  await loadTestCore();
});

const editor = readFileSync(
  fileURLToPath(new URL("../ui/collaborative-markdown-editor.tsx", import.meta.url)),
  "utf8",
);

test("the shared copy is seeded from the file only when the relay has nothing yet", () => {
  const fresh = new Y.Doc();
  assert.equal(seedIfEmpty(fresh, "local text"), true);
  assert.equal(fresh.getText("body").toString(), "local text");

  const shared = new Y.Doc();
  shared.getText("body").insert(0, "shared text");
  assert.equal(seedIfEmpty(shared, "local text"), false, "the relay copy is never replaced by the file");
  assert.equal(shared.getText("body").toString(), "shared text");
});

test("seed: a live shared copy is never reconciled with the file", () => {
  const seed = editor.slice(editor.indexOf("const seed = () => {"), editor.indexOf("const onError ="));
  assert.match(seed, /if \(transport\?\.live\(\)\) \{[\s\S]*?sharedCopyRef\.current = true;[\s\S]*?seedIfEmpty\(doc,/);
  assert.ok(
    seed.indexOf("sharedCopyRef.current = true") < seed.indexOf("reconcileWithBody"),
    "the shared branch runs before the file reconcile",
  );
});

test("edits to the shared copy are never scheduled into the file", () => {
  const onYText = editor.slice(editor.indexOf("const onYText ="), editor.indexOf("yText.observe(onYText)"));
  assert.match(onYText, /if \(sharedCopyRef\.current\) \{/);
  assert.doesNotMatch(onYText, /transport\?\.live\(\)\) saver\.schedule/, "the old owner write-back is gone");
});

test("a file changed outside the app leaves the shared copy alone", () => {
  const stored = editor.slice(editor.indexOf("const seenBody = useRef(initialBody);"));
  assert.match(stored, /if \(!doc \|\| sharedCopyRef\.current \|\| !saver\.canTakeStored\(\)\) return;/);
});
