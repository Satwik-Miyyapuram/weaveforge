import { before, test } from "node:test";
import assert from "node:assert/strict";
import { highlightCodeBlock } from "@/lib/parts-2";

// The style rules each fence style adds to the page, kept to look up a span's colour.
const rules: string[] = [];

// The page stand-in comes after the grammars load: CodeMirror reads a real one on import.
before(async () => {
  await highlightCodeBlock("", "nosuchlang", "light");
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ textContent: "" }),
    head: { append: (el: { textContent: string }) => rules.push(el.textContent) },
  };
});

/** The colour the page's rules give the span around `token`. */
function colourOf(html: string, token: string): string | undefined {
  const cls = new RegExp(`<span class="([^"]+)">${token}</span>`).exec(html)?.[1];
  if (!cls) return undefined;
  const rule = rules.join("\n").split("\n").find((line) => cls.split(" ").some((c) => line.startsWith(`.${c} `) || line.startsWith(`.${c}{`)) && line.includes("color"));
  return /color:\s*([^;}]+)/.exec(rule ?? "")?.[1]?.trim();
}

test("a fenced block wears github-light's colours, text escaped", async () => {
  const html = await highlightCodeBlock("const a = 1 < 2;\n", "ts", "light");
  assert.match(html, /^<pre class="shiki github-light" style="background-color:#fff;color:#24292e" data-lang="ts" tabindex="0"><code>/);
  assert.equal(colourOf(html, "const"), "#d73a49", html);
  assert.equal(colourOf(html, "1"), "#005cc5", html);
  assert.match(html, /&lt;/);
  assert.doesNotMatch(html, /\n<\/code>/, "trailing newline dropped");
});

test("dark mode wears github-dark's colours", async () => {
  const html = await highlightCodeBlock("const s = 'x'; // c", "ts", "dark");
  assert.match(html, /^<pre class="shiki github-dark" style="background-color:#24292e;color:#e1e4e8"/);
  assert.equal(colourOf(html, "const"), "#f97583", html);
  assert.equal(colourOf(html, "'x'"), "#9ecbff", html);
  assert.equal(colourOf(html, "// c"), "#6a737d", html);
});

test("aliases resolve to their language", async () => {
  for (const info of ["py", "sh", "yml", "rust"]) {
    const html = await highlightCodeBlock("x = 1 # c", info, "light");
    assert.match(html, /<span class=/, info);
  }
});

test("an unknown language stays readable plain text", async () => {
  const html = await highlightCodeBlock("a <b> & c", "nosuchlang", "light");
  assert.equal(html, '<pre class="shiki github-light" style="background-color:#fff;color:#24292e" data-lang="nosuchlang" tabindex="0"><code>a &lt;b&gt; &amp; c</code></pre>');
});
