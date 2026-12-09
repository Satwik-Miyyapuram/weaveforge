/**
 * User-written text renders through the one markdown engine everywhere it is shown, in the same style
 * as a note: `Markdown` (and so `renderProseMarkdown`) for every free-text field.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "@/components/markdown/markdown";

test("Markdown renders a fenced code block as code, the way a note's preview does", () => {
  const html = renderToStaticMarkup(<Markdown>{"Run this:\n```js\nlet a = 1 < 2;\n```\nDone **now**."}</Markdown>);
  assert.match(html, /<pre class="md-code" data-lang="js"><code>let a = 1 &lt; 2;\n?<\/code><\/pre>/);
  assert.match(html, /<strong>now<\/strong>/);
  assert.doesNotMatch(html, /```/);
});

const src = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

// Each free-text field a person writes, and the file that shows it. Quoted PDF text, diffs, commit
// messages and run commands stay verbatim on purpose: they are not markdown someone wrote.
const FIELDS: Array<[file: string, expr: string]> = [
  ["features/sharing/ui/note-comments.tsx", "c.body"],
  ["features/org/ui/supervision-screen.tsx", "m.description"],
  ["features/org/ui/supervision-screen.tsx", "l.body"],
  ["features/org/ui/supervision-screen.tsx", "e.resultNote"],
  ["features/org/ui/supervision-screen.tsx", "selectedSnapshot.note"],
  ["features/relations/ui/graph-side-panel.tsx", "edge.note"],
  ["features/sharing/ui/shared-item-renderer.tsx", "exp.hypothesis"],
  ["features/papers/ui/paper-note.tsx", "paper.abstract"],
  ["features/papers/ui/paper-annotations.tsx", "a.comment"],
  ["features/relations/ui/graph-side-panel.tsx", "ann.comment"],
  ["features/plan/ui/milestone-card.tsx", "m.description"],
  ["features/release-notices/ui/release-notice-banner.tsx", "body"],
  ["features/experiments/ui/experiment-detail-screen.tsx", "exp.hypothesis"],
  ["features/experiments/ui/experiment-detail-screen.tsx", "exp.resultNote"],
];

for (const [file, expr] of FIELDS) {
  test(`${file} shows ${expr} through Markdown`, () => {
    const text = src(file);
    const escaped = expr.replace(/\./g, "\\.");
    // assert.ok, not assert.match: a failed match prints the whole source file.
    assert.ok(new RegExp(`<Markdown[^>]*>\\{${escaped}\\}</Markdown>`).test(text), `${expr} goes through Markdown`);
    assert.ok(!new RegExp(`<(p|span)[^>]*>\\{${escaped}\\}</\\1>`).test(text), `${expr} is not shown as plain text`);
  });
}
