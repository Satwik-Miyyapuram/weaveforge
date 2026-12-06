/**
 * A note changed outside the app shows the new text in its open editor. The
 * workspace read its body once, on open, and the editor seeded from it once, so
 * an outside edit reached the file and the explorer but never the open tab.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const screen = read("../ui/workspace-screen.tsx");
const refresh = read("../ui/use-outside-edit-refresh.ts");
const editor = read("../../collab/ui/collaborative-markdown-editor.tsx");

test("an outside edit reads every opened note's body again", () => {
  assert.match(screen, /documentsRef = useOutsideEditRefresh\(documents, hydrate, reload\)/);
  assert.match(refresh, /onOutsideEditsTakenIn\(\(\) => \{[\s\S]*?hydrate\(/);
});

test("the open editor takes a new stored body only when it has nothing unsaved", () => {
  assert.match(editor, /saver\.canTakeStored\(\)[\s\S]*?takeStoredBody\(/);
  // The mount body is the seed's; only a later one is an outside change.
  assert.match(editor, /seenBody\.current === initialBody/);
});

test("a note added or removed outside the app shows in the explorer without a reload", () => {
  assert.match(screen, /useOutsideEditRefresh\(documents, hydrate, reload\)/);
  assert.match(refresh, /const readTree = \(\) => void reload\(\)/);
  assert.match(refresh, /onOutsideEditsTakenIn\(\(\) => \{[\s\S]*?readTree\(\);\s*\}\);/);
  assert.match(refresh, /onOutsideRemovals\(\(\) => readTree\(\)\)/);
});

test("each reload forgets the notes marked gone", () => {
  assert.match(screen, /const reload = useCallback\(async \(\) => \{[\s\S]*?show\([^;]*\);\s*forgetGone\(\);/);
});

test("a reload that finishes after a newer one does not paint its older tree", () => {
  assert.match(screen, /const data = await loadWorkspace\(hydrated\);\s*\/\/[^\n]*\n\s*if \(load !== loadRef\.current\) return data;/);
});
