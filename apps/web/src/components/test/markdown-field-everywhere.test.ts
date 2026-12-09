/**
 * Every long markdown field is written in the note editor (`MarkdownField`), as a log entry is:
 * one editor for text that is shown with `<Markdown>`. Quick one-line composers (the reader's
 * selection bar, comment threads, where Enter sends) stay plain inputs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

const FORMS = [
  "features/plan/ui/milestone-form.tsx",
  "features/logbook/ui/logbook-screen.tsx",
  "features/experiments/ui/experiment-detail-screen.tsx",
  "features/reader/ui/annotation-sidebar.tsx",
];

for (const file of FORMS) {
  test(`${file} writes markdown in the note editor`, () => {
    const text = src(file);
    assert.doesNotMatch(text, /<textarea/);
    assert.match(text, /<MarkdownField\b/);
  });
}
