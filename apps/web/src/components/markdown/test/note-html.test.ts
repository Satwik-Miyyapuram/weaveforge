import assert from "node:assert/strict";
import test from "node:test";

import { renderProseMarkdown } from "@/components/markdown/markdown";
import { loadMathRenderer } from "@/components/markdown/math-renderer";
import { sanitizeInlineStyle } from "@/components/markdown/note-html";

/**
 * Applies the real `sanitizeInlineStyle` hook to every `style="..."` attribute,
 * matching what `sanitizeNoteHtml` does inside DOMPurify without needing a DOM.
 */
function sanitizeStyles(html: string): string {
  return html.replace(/\sstyle="([^"]*)"/gi, (_m, raw: string) => {
    const cleaned = sanitizeInlineStyle(raw);
    return cleaned ? ` style="${cleaned}"` : "";
  });
}

test("sanitizeInlineStyle blocks image-set, url, comments, and background/list-style shorthands", () => {
  assert.equal(sanitizeInlineStyle("background: image-set('https://tracker.example/p.png' 1x)"), "");
  assert.equal(sanitizeInlineStyle("background: -webkit-image-set('https://tracker.example/p.png' 1x)"), "");
  assert.equal(sanitizeInlineStyle("list-style: image-set('https://tracker.example/p.png' 1x)"), "");
  assert.equal(sanitizeInlineStyle("background-color: image('https://tracker.example/p.png')"), "");
  assert.equal(sanitizeInlineStyle("background-color: cross-fade(url(a), red)"), "");
  assert.equal(sanitizeInlineStyle("background-color: src('https://tracker.example/p.png')"), "");
  assert.equal(sanitizeInlineStyle("background-color: element(#foo)"), "");
  assert.equal(sanitizeInlineStyle("color: red /* comment */"), "");
  assert.equal(sanitizeInlineStyle("color: https://tracker.example/p.png"), "");
  assert.equal(sanitizeInlineStyle("color: //tracker.example/p.png"), "");
  assert.equal(sanitizeInlineStyle("position: fixed; top: 0; z-index: 9999"), "");

  assert.equal(sanitizeInlineStyle("background-color: #f0f0f0; color: navy; list-style-type: disc"), "background-color: #f0f0f0; color: navy; list-style-type: disc");
});

test("inline HTML beside KaTeX math and cropped images preserves trusted styles while stripping untrusted styles", async () => {
  const mathRenderer = await loadMathRenderer();
  const md = [
    'Line 1 <br> H<sub>2</sub>O <kbd>Enter</kbd> $\\frac{a}{b}$ ![fig c=10,20,30,40|50%](https://example.test/a.png) <span style="position:fixed;top:0;color:red">hi</span>',
  ].join("\n");

  const html = renderProseMarkdown(md, { mathRenderer, sanitizeHtml: sanitizeStyles });

  // KaTeX fraction layout styles (`top:` and `border-bottom-width:`) survive sanitization.
  assert.match(html, /class="katex"/);
  assert.match(html, /style="[^"]*top:/, "KaTeX vlist top: positioning is preserved");
  assert.match(html, /style="[^"]*border-bottom-width:/, "KaTeX frac-line border-bottom-width: is preserved");

  // Cropped markdown image keeps width and clip-path:inset(...)
  assert.match(html, /<img[^>]*style="width:50%;clip-path:inset\(20% 30% 40% 10%\)"/);

  // Inline HTML tags render, while untrusted overlay styles are stripped and safe color stays.
  assert.match(html, /<br>/);
  assert.match(html, /<sub>2<\/sub>/);
  assert.match(html, /<kbd>Enter<\/kbd>/);
  assert.match(html, /<span style="color: red">hi<\/span>/);
  assert.doesNotMatch(html, /position\s*:\s*fixed/i);
});

test("table cell mixing <br> and KaTeX preserves KaTeX layout styles", async () => {
  const mathRenderer = await loadMathRenderer();
  const table = "| Formula |\n|---|\n| First<br>$\\frac{x^2}{y}$ |";
  const html = renderProseMarkdown(table, { mathRenderer, sanitizeHtml: sanitizeStyles });

  assert.match(html, /<td>First<br><span class="katex">/);
  assert.match(html, /style="[^"]*border-bottom-width:/);
  assert.match(html, /style="[^"]*top:/);
});

test("literal placeholder-like text in markdown cannot collide with or forge trusted slots", async () => {
  const mathRenderer = await loadMathRenderer();
  const md = 'Literal wftrusted0z <br> $\\frac{a}{b}$ <span style="position:fixed">bad</span>';
  const html = renderProseMarkdown(md, { mathRenderer, sanitizeHtml: sanitizeStyles });

  assert.match(html, /Literal wftrusted0z/);
  assert.match(html, /style="[^"]*border-bottom-width:/);
  assert.match(html, /<span>bad<\/span>/);
});
