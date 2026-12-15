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

test("tokens wear the colour Shiki's grammar gave them", async () => {
  // [language, code, token as a pattern, colour]
  const cases: [string, string, string, string][] = [
    ["ts", "const f = () => 1;", "=&gt;", "#d73a49"],
    ["c", "#include <stdio.h>\nint main(void) { printf(\"%d\\n\", 1); }", "int", "#d73a49"],
    ["c", "#include <stdio.h>\n", "#include", "#d73a49"],
    ["c", "char *s = \"a\\n\";", "\\\\n", "#005cc5"],
    ["css", "a { color: #fff; }", "color", "#005cc5"],
    ["css", "a { color: #fff; }", "#fff", "#005cc5"],
    ["yaml", "key: value", "value", "#032f62"],
    ["bash", "grep -n x", "-n", "#005cc5"],
    ["html", "<div class=\"a\"></div>", "=", "#24292e"],
    ["html", "<p>&amp;</p>", "&amp;amp;", "#005cc5"],
    ["diff", "@@ -1 +1 @@\n-a\n+b", "@@ -1 \\+1 @@", "#6f42c1"],
    ["scss", "$c: 1px; a { &:hover { margin: $c; } }", "\\$c", "#e36209"],
    ["latex", "\\section{Intro} $x$", "\\\\section", "#005cc5"],
  ];
  for (const [lang, code, token, want] of cases) {
    const html = await highlightCodeBlock(code, lang, "light");
    assert.equal(colourOf(html, token), want, `${lang} ${token}: ${html}`);
  }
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
