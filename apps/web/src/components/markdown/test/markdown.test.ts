import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderMarkdownPlain, renderMarkdownWithShiki, renderProseMarkdown, splitFences } from "@/components/markdown/markdown";
import { loadMathRenderer } from "@/components/markdown/math-renderer";

/**
 * The maths tests load KaTeX explicitly, and the app deliberately does not.
 *
 * `renderProseMarkdown` is synchronous and used to import KaTeX at module scope,
 * which put 75 KB of it in the first-load JS of six routes — including ones whose
 * screens have no maths on them. The renderer is loaded on demand now, and until
 * it arrives maths renders as a placeholder holding the source TeX.
 *
 * So the assertions below pass the renderer they are about. That keeps them
 * strong (real KaTeX output, real `trust: false` behaviour, real macro isolation)
 * while the default path is exercised by the placeholder tests further down.
 */
async function withKatex(): Promise<{ mathRenderer: Awaited<ReturnType<typeof loadMathRenderer>> }> {
  return { mathRenderer: await loadMathRenderer() };
}

test("renders inline and display equations locally", async () => {
  const options = await withKatex();
  const inline = renderProseMarkdown("The latent is $z = \\mu + \\sigma\\epsilon$.", options);
  const display = renderProseMarkdown("$$\\mathcal{L}_{VAE} = x^2$$", options);

  assert.match(inline, /class="katex"/);
  assert.match(display, /class="katex-display"/);
  assert.match(display, /mathcal/);
});

test("without a loaded renderer, maths is a placeholder holding the TeX", () => {
  // The default path, and the reason it is safe: a reader whose chunk has not
  // arrived (or never will) sees the formula the author wrote, not an empty box.
  const html = renderProseMarkdown("The latent is $z = \\mu$.", { mathRenderer: null });

  assert.match(html, /class="math-pending"/);
  assert.match(html, /z = \\mu/, "the source is shown, escaped");
  assert.doesNotMatch(html, /class="katex"/);
});

test("keeps code, escaped dollars, and URL dollars out of equation rendering", () => {
  const html = renderProseMarkdown("Price: \\$5. Code: `$x$`. Link: https://example.test/?value=$x$.");

  assert.equal((html.match(/class="katex"/g) ?? []).length, 0);
  assert.match(html, /<code>\$x\$<\/code>/);
  assert.match(html, /Price: \$5/);
  assert.match(html, /value=\$x\$/);
});

test("fails safely for untrusted or invalid TeX", async () => {
  const options = await withKatex();
  const html = renderProseMarkdown(
    "$\\href{javascript:alert(1)}{unsafe}$ and $\\notARealCommand$ and <script>alert(1)</script>",
    options,
  );

  assert.doesNotMatch(html, /href="javascript:/i);
  assert.doesNotMatch(html, /<script>/i);
  assert.match(html, /mathcolor="#cc0000"/);
});

test("renders a GFM table, with alignment and ragged rows", () => {
  const html = renderProseMarkdown(
    ["| Gene | p | Note |", "|---|--:|:-:|", "| TP53 | 0.01 | driver |", "| BRCA1 |"].join("\n"),
  );

  assert.match(html, /<table class="md-table">/);
  assert.match(html, /<th>Gene<\/th>/);
  assert.match(html, /<th class="md-right">p<\/th>/);
  assert.match(html, /<th class="md-center">Note<\/th>/);
  // The short row keeps its cell and gains empty ones rather than vanishing.
  assert.match(html, /<td>BRCA1<\/td><td class="md-right"><\/td><td class="md-center"><\/td>/);
});

test("leaves a pipe that is not a table alone", () => {
  const html = renderProseMarkdown("| not a table, no divider row");

  assert.doesNotMatch(html, /<table/);
  assert.match(html, /not a table/);
});

test("renders numbered lists as an ordered list", () => {
  const html = renderProseMarkdown(["1. first", "2. second", "- bullet"].join("\n"));

  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<ul><li>bullet<\/li><\/ul>/);
});

test("a numbered list split by blank lines or other lines keeps counting from its own numbers", () => {
  const html = renderProseMarkdown(["1. first", "", "2. second", "note", "3. third"].join("\n"));

  assert.equal(html, '<ol><li>first</li></ol><ol start="2"><li>second</li></ol><p>note</p><ol start="3"><li>third</li></ol>');
});

test("an indented list item nests inside the item above it", () => {
  const html = renderProseMarkdown(["1. a", "   - sub", "   - sub2", "2. b"].join("\n"));

  assert.equal(html, "<ol><li>a<ul><li>sub</li><li>sub2</li></ul></li><li>b</li></ol>");
});

test("a nested list closes back to the outer level and deeper levels nest again", () => {
  const html = renderProseMarkdown(["- a", "  - b", "    - c", "- d"].join("\n"));

  assert.equal(html, "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>");
});

test("a tab-indented item nests like four spaces", () => {
  assert.equal(renderProseMarkdown("- a\n\t- b"), "<ul><li>a<ul><li>b</li></ul></li></ul>");
});

test("an indented plain line continues the list item above it", () => {
  const html = renderProseMarkdown(["- first line", "  still first", "- second"].join("\n"));

  assert.equal(html, "<ul><li>first line still first</li><li>second</li></ul>");
});

test("an unindented plain line still ends the list", () => {
  assert.equal(renderProseMarkdown(["- a", "after"].join("\n")), "<ul><li>a</li></ul><p>after</p>");
});

test("the plain render keeps one block per line so text stays under its ink", () => {
  const html = renderMarkdownPlain(["1. a", "   - sub", "   more"].join("\n"));

  assert.equal(html, "<ol><li>a</li></ol><ul><li>sub</li></ul><p>   more</p>");
});

test("a numbered list starting at 1 has no start attribute", () => {
  assert.equal(renderProseMarkdown("1) only"), "<ol><li>only</li></ol>");
});

test("links a root-relative target in the same tab, and leaves a bare file name as text", () => {
  const html = renderProseMarkdown("See [paste](/docs/paste) and [other](other.md).");

  assert.match(html, /<a href="\/docs\/paste">paste<\/a>/);
  assert.doesNotMatch(html, /href="other\.md"/);
  assert.match(html, /\[other\]\(other\.md\)/);
});

test("renderMarkdownPlain renders prose around a fence and escapes the code", () => {
  const html = renderMarkdownPlain("## Title\n\n```ts\nconst a = 1 < 2;\n```\n\n- item");

  assert.match(html, /<h2[^>]*>Title<\/h2>/);
  assert.match(html, /<pre class="md-code" data-lang="ts"><code>const a = 1 &lt; 2;\n<\/code><\/pre>/);
  assert.match(html, /<ul><li>item<\/li><\/ul>/);
});

test("an image reference is rendered whatever store it names", () => {
  // The sheet's text layer renders through this one plain pass, and a paper
  // note's figure is `paperimg:` — not a URL the browser can fetch, so the
  // prefix was simply not matched and the image came out as its own markdown
  // source. All four prefixes a note may carry become an `<img>`; making the
  // src fetchable is the caller's `resolveImageSrc`.
  const html = renderMarkdownPlain(
    [
      "![a](vault:u/p/a.png)",
      "![b](paperimg:u/p/b.png)",
      "![c](reportimg:u/p/c.png)",
      "![d](https://example.test/d.png)",
    ].join("\n\n"),
  );
  assert.equal((html.match(/<img /g) ?? []).length, 4);
  assert.match(html, /src="paperimg:u\/p\/b\.png"/);
  assert.doesNotMatch(html, /!\[b\]/);
});

test("resolveImageSrc rewrites a src, and a null answer drops the reference", () => {
  const asked: string[] = [];
  const html = renderMarkdownPlain("![a](paperimg:u/p/a.png)\n\n![b](paperimg:u/p/gone.png)", {
    resolveImageSrc: (src) => {
      asked.push(src);
      return src.endsWith("a.png") ? "blob:resolved" : null;
    },
  });

  assert.deepEqual(asked, ["paperimg:u/p/a.png", "paperimg:u/p/gone.png"]);
  assert.match(html, /src="blob:resolved"/);
  // The one that could not be fetched is gone, not a broken image.
  assert.doesNotMatch(html, /gone\.png/);
  assert.equal((html.match(/<img /g) ?? []).length, 1);
});

test("a picture at a blob: URL of an https page stays one image, not a link inside its src", () => {
  const url = "blob:https://app.localhost/dafa82a1-b6c3-4441-8397-3a1297ff7421";
  const html = renderMarkdownPlain(`![pic](${url})`);
  assert.match(html, new RegExp(`<img src="${url}" alt="pic"`));
  assert.doesNotMatch(html, /<a /);
  assert.match(renderMarkdownPlain("see https://x.org now"), /<a href="https:\/\/x\.org"/);
});

test("two Shiki renders in flight do not share a fence cursor", async () => {
  // A note opened from a link renders its preview and, a moment later, its
  // full body. Both passes await the highlighter between fences; a shared
  // global regex let each reset the other's position, and the first pass
  // came back with its prose twice.
  const fence = "```";
  const short = ["# Head", "", `${fence}mermaid`, "A-->B", fence, "", "tail"].join("\n");
  const long = [short, "", "## More", "", `${fence}js`, "x", fence, "", "end"].join("\n");
  const slow = async (code: string, info: string) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return `<pre data-lang="${info}">${code}</pre>`;
  };
  const [a, b] = await Promise.all([
    renderMarkdownWithShiki(short, "light", slow),
    renderMarkdownWithShiki(long, "light", slow),
  ]);
  assert.equal((a.match(/Head/g) ?? []).length, 1);
  assert.equal((a.match(/tail/g) ?? []).length, 1);
  assert.equal((b.match(/Head/g) ?? []).length, 1);
  assert.equal((b.match(/<pre /g) ?? []).length, 2);
});

test("two display formulas on one line stay two, not one spanning both (13-08)", () => {
  const html = renderProseMarkdown("$$a$$ and $$b$$", { mathRenderer: null });
  assert.doesNotMatch(html, /data-tex="a\$\$ and \$\$b"/);
  assert.equal(renderProseMarkdown("$$x + y$$", { mathRenderer: null }), '<div class="math-display"><div class="math-pending" data-tex="x + y">x + y</div></div>');
});

test("splitFences returns prose and fences in order, with info and body (13-07)", () => {
  assert.deepEqual(splitFences("intro\n```ts x\nconst a = 1;\n```\nmid\n```\nb\n```"), [
    { kind: "prose", text: "intro\n" },
    { kind: "fence", info: "ts x", code: "const a = 1;\n" },
    { kind: "prose", text: "\nmid\n" },
    { kind: "fence", info: "", code: "b\n" },
  ]);
  assert.deepEqual(splitFences(""), []);
  assert.deepEqual(splitFences("only prose"), [{ kind: "prose", text: "only prose" }]);
  assert.deepEqual(splitFences("```\nunclosed"), [{ kind: "prose", text: "```\nunclosed" }]);
});

test("a table needs no leading pipe, keeps escaped pipes, and takes wrapped rows", () => {
  const noLeadingPipe = renderProseMarkdown("a | b\n--- | ---\n1 | 2");
  assert.match(noLeadingPipe, /<table class="md-table">/);
  assert.match(noLeadingPipe, /<td>1<\/td><td>2<\/td>/);

  const escaped = renderProseMarkdown("| code | note |\n|---|---|\n| a \\| b | c \\|");
  assert.match(escaped, /<td>a \| b<\/td><td>c \|<\/td>/);

  const wrapped = renderProseMarkdown("| k | v |\n|---|---|\n| one | first part\nsecond part |\n| two | 2 |");
  assert.match(wrapped, /<td>one<\/td><td>first part second part<\/td>/);
  assert.match(wrapped, /<td>two<\/td><td>2<\/td>/);

  const afterBlank = renderProseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\nafter");
  assert.match(afterBlank, /<p>after<\/p>/);
});

test("prose on the line straight after a table joins its last cell, not a paragraph", () => {
  // Deliberate: a bare line with no pipe is the rest of the cell above (see tableCells).
  // GFM would make it a row of its own, so this is a known difference, pinned here.
  const html = renderProseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\nafter the table");
  assert.match(html, /<td>2 after the table<\/td>/);
  assert.doesNotMatch(html, /<p>after the table<\/p>/);
});

test("a list or heading straight after a table still ends it", () => {
  const list = renderProseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n- item");
  assert.match(list, /<\/table>/);
  assert.match(list, /<li>item<\/li>/);
  const heading = renderProseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n## after");
  assert.match(heading, /<h2[^>]*>after<\/h2>/);
});

test("inline and bracketed maths render; dollar amounts and code stay text", async () => {
  const options = await withKatex();
  const midParagraph = renderProseMarkdown("mid $$x+y$$ para", options);
  assert.match(midParagraph, /<span class="math-display-inline">[\s\S]*class="katex"/);
  assert.doesNotMatch(midParagraph, /\$/, "no stray dollar left behind");

  const brackets = renderProseMarkdown("\\(x^2\\) and \\[y\\]", options);
  assert.equal((brackets.match(/class="katex"/g) ?? []).length, 2);

  const prices = renderProseMarkdown("It costs $5 and $10 in total.", { mathRenderer: null });
  assert.doesNotMatch(prices, /math-pending/);
  assert.match(prices, /\$5 and \$10/);

  const code = renderProseMarkdown("Use `$x$` literally.", { mathRenderer: null });
  assert.match(code, /<code>\$x\$<\/code>/);
  assert.doesNotMatch(code, /math-pending/);
});

test("backslash escapes are literal, as in Obsidian: an escaped bracket glued to text is not maths", async () => {
  const options = await withKatex();
  // A Google Docs export: every TeX backslash doubled, `_ [ ] =` escaped, no `$`.
  const docs = renderProseMarkdown("| loss |\n|---|\n| \\\\mathbb{E}\\_{y}\\[\\\\sum\\_t x\\] \\= 1 |", options);
  assert.doesNotMatch(docs, /katex/);
  assert.match(docs, /<td>\\mathbb\{E\}_\{y\}\[\\sum_t x\] = 1<\/td>/);

  const stars = renderProseMarkdown("a \\*not em\\* and \\_not em\\_", { mathRenderer: null });
  assert.match(stars, /a \*not em\* and _not em_/);

  const spaced = renderProseMarkdown("then \\[y\\] and (\\(x\\))", options);
  assert.equal((spaced.match(/class="katex"/g) ?? []).length, 2, "\\[ \\( after a space or bracket are still maths");
});

test("a display block may open or close on a line with content, and invalid TeX does not throw", async () => {
  const options = await withKatex();
  const multi = renderProseMarkdown("$$x+y\n+z$$", options);
  assert.match(multi, /<div class="math-display">[\s\S]*katex-display/);
  assert.doesNotMatch(multi, /<p>\$\$/);

  assert.doesNotThrow(() => renderProseMarkdown("$\\frac{$ and \\(\\unclosed", options));
});

test("each heading level renders as its own heading element; seven hashes stay text", () => {
  const html = renderProseMarkdown("# one\n## two\n### three\n#### four\n##### five\n###### six\n####### seven");
  for (const [level, word] of [[1, "one"], [2, "two"], [3, "three"], [4, "four"], [5, "five"], [6, "six"]] as const) {
    assert.match(html, new RegExp(`<h${level} id="${word}">${word}</h${level}>`));
  }
  assert.doesNotMatch(html, /class="md-h/);
  assert.match(html, /<p>####### seven<\/p>/);
});

test("a heading needs a space after its hashes", () => {
  assert.match(renderProseMarkdown("####four"), /<p>####four<\/p>/);
});

test("a heading of hashes alone is not an empty heading", () => {
  assert.doesNotMatch(renderProseMarkdown("####"), /<h\d/);
});

test("hashes followed only by whitespace are not an empty heading", () => {
  for (const line of ["#### ", "#   ", "###### 	"]) {
    assert.doesNotMatch(renderProseMarkdown(line), /<h\d/, JSON.stringify(line));
  }
});

test("inline code and maths inside a level-four heading keep their markup", () => {
  const html = renderProseMarkdown("#### `code` and $x^2$ here");
  assert.match(html, /<h4[^>]*><code>code<\/code> and <span class="(katex|math-pending)"/);
});

/** The font-size value that the first rule with exactly this selector sets. */
/** The font-size and font-style a heading rule sets, as one string. */
function headingLook(selector: string): string {
  const css = readFileSync(fileURLToPath(new URL("../../../app/styles/markdown.css", import.meta.url)), "utf8");
  for (const block of css.split("}")) {
    const open = block.indexOf("{");
    if (open < 0) continue;
    const head = block.slice(0, open).replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (head !== selector) continue;
    const body = block.slice(open + 1);
    const size = /font-size:\s*([^;]+)/.exec(body)?.[1]?.trim();
    assert.ok(size, `${selector} sets no font-size`);
    return `${size} ${/font-style:\s*([^;]+)/.exec(body)?.[1]?.trim() ?? "normal"}`;
  }
  assert.fail(`no rule for ${selector}`);
}

// As in Google Docs, levels 5 and 6 share a size and level 6 is italic.
test("levels four, five and six each look different", () => {
  const looks = ["h4", "h5", "h6"].map((level) => headingLook(`.markdown ${level}`));
  assert.equal(new Set(looks).size, 3, `looks must differ: ${looks.join(", ")}`);
});

test("code spans and backslash escapes keep their order and are escaped once", () => {
  const html = renderProseMarkdown("a \\* `<a>` \\_ `b & c` \\<");
  assert.match(html, /a \* <code>&lt;a&gt;<\/code> _ <code>b &amp; c<\/code> &lt;/);
});

test("bold and italic wrap code spans, maths and wikilinks, in a table cell too", () => {
  const resolveWikilink = (target: string) => ({ href: `/n/${target}`, unresolved: false });
  const opts = { mathRenderer: null, resolveWikilink };
  assert.match(renderProseMarkdown("**`npm ci`** first", opts), /<strong><code>npm ci<\/code><\/strong> first/);
  assert.match(renderProseMarkdown("**$x$ wins**", opts), /<strong><span class="math-pending" data-tex="x">x<\/span> wins<\/strong>/);
  assert.match(renderProseMarkdown("_see [[Note]]_", opts), /<em>see <a class="wikilink"[^>]*>Note<\/a><\/em>/);

  const table = renderProseMarkdown("| a | b |\n|---|---|\n| **x** | **run `c` now** and **[[Note]]** |", opts);
  assert.match(table, /<td><strong>x<\/strong><\/td><td><strong>run <code>c<\/code> now<\/strong> and <strong><a class="wikilink"[^>]*>Note<\/a><\/strong><\/td>/);
});

test("maths or a wikilink inside an image or link target stays text, never markup in an attribute", () => {
  const resolveWikilink = (target: string) => ({ href: `/n/${target}`, unresolved: false });
  const image = renderProseMarkdown('![$a"b$](https://x.y/i.png)', { mathRenderer: null, resolveWikilink });
  assert.doesNotMatch(image, /alt="[^"]*</);
  const link = renderProseMarkdown("[t](/p[[N]])", { mathRenderer: null, resolveWikilink });
  assert.doesNotMatch(link, /href="[^"]*</);
});

// Stands in for DOMPurify: proves the HTML went through the caller's sanitizer.
const dropScripts = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "");

test("without a sanitizer, raw HTML stays escaped text", () => {
  const html = renderProseMarkdown("press <kbd>x</kbd>\n\n<div>a</div>");
  assert.match(html, /&lt;kbd&gt;x&lt;\/kbd&gt;/);
  assert.match(html, /&lt;div&gt;a&lt;\/div&gt;/);
});

test("with a sanitizer, inline HTML renders inside formatted text and table cells", () => {
  const opts = { sanitizeHtml: dropScripts, mathRenderer: null };
  assert.match(renderProseMarkdown("press **<kbd>x</kbd>** now", opts), /<p>press <strong><kbd>x<\/kbd><\/strong> now<\/p>/);
  assert.match(renderProseMarkdown('<span style="color:red">a</span>', opts), /<p><span style="color:red">a<\/span><\/p>/);
  const table = renderProseMarkdown("| a |\n|---|\n| one<br>two |", opts);
  assert.match(table, /<td>one<br>two<\/td>/);
  assert.equal(renderProseMarkdown("x <script>alert(1)</script> y", opts), "<p>x  y</p>");
});

test("with a sanitizer, autolinks, emails, comparisons and code spans are not tags", () => {
  const opts = { sanitizeHtml: dropScripts, mathRenderer: null };
  assert.match(renderProseMarkdown("a < b and c > d", opts), /a &lt; b and c &gt; d/);
  assert.match(renderProseMarkdown("`<b>x</b>`", opts), /<code>&lt;b&gt;x&lt;\/b&gt;<\/code>/);
  assert.doesNotMatch(renderProseMarkdown("<https://x.y>", opts), /<https/);
});

test("with a sanitizer, an HTML block renders raw until a blank line", () => {
  const opts = { sanitizeHtml: dropScripts, mathRenderer: null };
  const html = renderProseMarkdown("<details>\n<summary>More</summary>\n**not bold**\n</details>\n\nafter", opts);
  assert.equal(html, "<details>\n<summary>More</summary>\n**not bold**\n</details><p>after</p>");
  assert.equal(renderProseMarkdown("<div>a</div>\n<script>x</script>", opts), "<div>a</div>\n");
});
