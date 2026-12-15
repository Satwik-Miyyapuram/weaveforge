import { test } from "node:test";
import assert from "node:assert/strict";
import { highlightCodeBlock } from "@/lib/parts-2";

test("a fenced block is coloured by the editor's lezer grammars, text escaped", async () => {
  const html = await highlightCodeBlock("const a = 1 < 2;\n", "ts");
  assert.match(html, /^<pre class="shiki" data-lang="ts" tabindex="0"><code>/);
  assert.match(html, /<span class="[^"]+">const<\/span>/, html);
  assert.match(html, /&lt;/);
  assert.doesNotMatch(html, /\n<\/code>/, "trailing newline dropped");
});

test("aliases resolve to their language", async () => {
  for (const info of ["py", "sh", "yml", "rust"]) {
    const html = await highlightCodeBlock("x = 1 # c", info);
    assert.match(html, /<span class=/, info);
  }
});

test("an unknown language stays readable plain text", async () => {
  const html = await highlightCodeBlock("a <b> & c", "nosuchlang");
  assert.equal(html, '<pre class="shiki" data-lang="nosuchlang" tabindex="0"><code>a &lt;b&gt; &amp; c</code></pre>');
});
