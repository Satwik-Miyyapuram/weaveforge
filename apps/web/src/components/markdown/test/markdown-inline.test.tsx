/**
 * Titles and other one-line text render through the same markdown engine as notes, inline: bold, italics,
 * code, strikethrough and maths, with no block wrapper, and nothing a plain title already means changes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { EntityCard } from "@/components/entity-card";
import { Markdown, MarkdownInline, renderInlineMarkdown } from "@/components/markdown/markdown";

test("inline markdown: bold, italics, code and strikethrough, with no paragraph", () => {
  const html = renderInlineMarkdown("**Bold** *it* `a_b` ~~gone~~");
  assert.equal(html, "<strong>Bold</strong> <em>it</em> <code>a_b</code> <del>gone</del>");
});

test("inline markdown: maths renders through the same renderer as notes", () => {
  const html = renderInlineMarkdown("Loss $x^2$", { mathRenderer: { renderToString: (tex: string) => `<m>${tex}</m>` } as never });
  assert.equal(html, "Loss <m>x^2</m>");
});

test("inline markdown: a plain title keeps its text", () => {
  assert.equal(renderInlineMarkdown("my_note_v2"), "my_note_v2");
  assert.equal(renderInlineMarkdown("Costs $5 and $10"), "Costs $5 and $10");
  assert.equal(renderInlineMarkdown("2 * 3 = 6"), "2 * 3 = 6");
  assert.equal(renderInlineMarkdown("<script>x</script>"), "&lt;script&gt;x&lt;/script&gt;");
});

test("strikethrough also works in block markdown", () => {
  assert.match(renderToStaticMarkup(<Markdown>{"~~old~~ new"}</Markdown>), /<del>old<\/del> new/);
});

test("MarkdownInline is a span, so it fits inside a heading or a button", () => {
  const html = renderToStaticMarkup(<MarkdownInline>{"**A** title"}</MarkdownInline>);
  assert.equal(html, '<span class="markdown-inline"><strong>A</strong> title</span>');
});

test("an entity card renders a text title as inline markdown", () => {
  const html = renderToStaticMarkup(<EntityCard title="Run **3** of `train`" />);
  assert.match(html, /<h3 class="entity-card-title"[^>]*><span class="markdown-inline">Run <strong>3<\/strong> of <code>train<\/code><\/span><\/h3>/);
});

const src = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

// One-line user text shown outside an entity card. A <select> option stays plain: it cannot hold markup.
const TITLES: Array<[file: string, expr: string]> = [
  ["features/org/ui/supervision-screen.tsx", "m.title"],
  ["features/org/ui/supervision-screen.tsx", "r.title"],
  ["features/plan/ui/milestone-card.tsx", "c.notes"],
  ["features/vault/ui/vault-screen/page-editor.tsx", "page.title"],
  ["features/sharing/ui/shared-item-renderer.tsx", "title"],
  ["features/sharing/ui/shared-item-renderer.tsx", "paper.title"],
];

for (const [file, expr] of TITLES) {
  test(`${file} shows ${expr} through MarkdownInline`, () => {
    const escaped = expr.replace(/\./g, "\.");
    // assert.ok, not assert.match: a failed match prints the whole source file.
    assert.ok(new RegExp(`<MarkdownInline>\{${escaped}\}</MarkdownInline>`).test(src(file)), `${expr} goes through MarkdownInline`);
  });
}
