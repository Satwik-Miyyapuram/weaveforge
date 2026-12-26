import { useEffect, useMemo, useRef, useState } from "react";
import { fenceHtml, mountCodeBlocks } from "@/lib/code-block-renderers";
import { readyCore } from "@/lib/rust-core";
import {
  loadedMathRenderer,
  loadMathRenderer,
  mathPlaceholder,
  type MathRenderer,
} from "./math-renderer";
import { alignClass, endsTable, isTableStart, splitRow, tableCells } from "./markdown-table";

/**
 * Minimal markdown-to-HTML for prose blocks (headings, lists, inline). Fenced
 * code blocks are highlighted separately in display mode.
 */
const escapeHtml = (value: string): string => readyCore().escapeHtml(value);

/** Resolve a `[[wikilink]]` target to a destination; unresolved = offer-to-create. */
interface WikilinkResolution {
  href: string;
  unresolved: boolean;
}
export type WikilinkResolver = (target: string, heading?: string) => WikilinkResolution;

/**
 * The extra lookups a caller may hand the renderer beyond wikilinks. `resolveImageSrc` turns
 * non-URL refs (`paperimg:<path>` from encrypted storage) into a src; `null` drops the reference.
 */
export interface MarkdownRenderOptions {
  resolveWikilink?: WikilinkResolver;
  /** `paperimg:`/`vault:` src → a fetchable URL, or null to drop the image. */
  resolveImageSrc?: (src: string) => string | null;
  /**
   * The maths renderer, when the caller has one. Undefined in the app (lazy KaTeX with a placeholder);
   * tests pass one to assert output without KaTeX or a DOM.
   */
  mathRenderer?: MathRenderer | null;
  /**
   * One block per source line: no nested lists, no continuation lines. The ink
   * page view and print need it, so each line's text stays under its strokes.
   */
  lineBlocks?: boolean;
  /**
   * Cleans raw HTML written in the note (`<kbd>`, `<details>`, `<span style>`…) so it
   * can render. Without one, raw HTML stays escaped text.
   */
  sanitizeHtml?: (html: string) => string;
}

/** Render one `[[inner]]` (inner already stripped of the brackets) to an anchor. */
function renderWikilink(inner: string, resolve: WikilinkResolver): string {
  const pipe = inner.indexOf("|");
  const link = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
  const alias = pipe === -1 ? "" : inner.slice(pipe + 1).trim();
  const hash = link.indexOf("#");
  const target = (hash === -1 ? link : link.slice(0, hash)).trim();
  const fragment = hash === -1 ? undefined : link.slice(hash + 1).trim();
  const isBlock = fragment?.startsWith("^") ?? false;
  const heading = isBlock ? undefined : fragment;
  const block = isBlock ? fragment!.slice(1).trim() || undefined : undefined;
  const label =
    alias ||
    (target && block ? `${target} › ^${block}` : target && heading ? `${target} › ${heading}` : target || heading || (block ? `^${block}` : ""));
  const res = resolve(target, heading ?? (block ? `^${block}` : undefined));
  let href = res.href;
  if (!res.unresolved) {
    if (block) href = `${res.href}#^${encodeURIComponent(block)}`;
    else if (heading) href = `${res.href}#${readyCore().headingSlug(heading)}`;
  }
  const cls = res.unresolved ? "wikilink wikilink--unresolved" : "wikilink";
  const create = res.unresolved ? ` data-create="${readyCore().escapeHtml(target)}"` : "";
  return `<a class="${cls}" href="${readyCore().escapeHtml(href)}" data-wikilink="1"${create}>${escapeHtml(label)}</a>`;
}

function formatText(
  s: string,
  options?: MarkdownRenderOptions,
  protectImage?: (imgHtml: string) => string,
): string {
  // Escape the whole string once for text nodes, then rebuild media/links with
  // attribute escaping applied to the *raw* captures (escapeAttr includes &quot;
  // and re-runs & → &amp; — so do not pass already-escaped strings into it).
  return escapeHtml(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/\b_([^_]+)_\b/g, "<em>$1</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(
      // Every prefix an image reference may carry; which the caller can fetch is `resolveImageSrc`'s answer.
      /!\[([^\]\uE001]*)\]\((blob:[^\s)\uE001]+|vault:[^\s)\uE001]+|paperimg:[^\s)\uE001]+|reportimg:[^\s)\uE001]+|https?:\/\/[^\s)\uE001]+)\)/g,
      (_m, rawAlt: string, src: string) => {
        // Captures here are already HTML-escaped; only quote-escape for attrs.
        // Alt suffixes (`|50%` width, `c=` crop, `left|right|center`, §markdown-figure-alt) become style and
        // class; the bare alt stays on a data attribute for the read view's image control.
        const { alt, width, crop, align } = readyCore().parseMdImageAlt(rawAlt);
        const safeAlt = alt.replace(/"/g, "&quot;");
        // The resolver answers a fetchable URL or null (drop the reference). Not `??`: that would map the
        // deliberate null back onto the raw src, the broken image the resolver refused.
        const resolver = options?.resolveImageSrc;
        const resolvedSrc = resolver ? resolver(src) : src;
        if (resolvedSrc == null) return "";
        const safeSrc = resolvedSrc.replace(/"/g, "&quot;");
        const styles: string[] = [];
        if (width) styles.push(`width:${width}`);
        // A crop as CSS: the image keeps its box and the clipped edges fall
        // outside it, which is what an inset clip-path does — geometry, not
        // bytes (the ink figure renders the same idea with a wrapper, because
        // a page's figure is a positioned box; text needs no wrapper).
        if (crop) {
          styles.push(`clip-path:inset(${crop[1]}% ${crop[2]}% ${crop[3]}% ${crop[0]}%)`);
        }
        const style = styles.length ? ` style="${styles.join(";")}"` : "";
        const alignClass = align ? ` md-figure-${align}` : "";
        const img = `<img src="${safeSrc}" alt="${safeAlt}" data-md-alt="${safeAlt}" class="md-image${alignClass}" loading="lazy"${style} />`;
        return protectImage ? protectImage(img) : img;
      },
    )
    // The target may hold one level of parentheses of its own
    // (`…/wiki/Foo_(bar)`), so a `)` only ends the link once they balance.
    .replace(
      /\[([^\]]+)\]\((https?:\/\/(?:[^\s()\uE001]|\([^\s()\uE001]*\))+)\)/g,
      (_m, label: string, href: string) => {
        const safeHref = href.replace(/"/g, "&quot;");
        return `<a href="${safeHref}" target="_blank" rel="noreferrer">${label}</a>`;
      },
    )
    // `<https://…>` and a bare `https://…` are links too — notes are full of
    // pasted addresses that nobody wraps in brackets. Anything already inside a
    // tag (an `href`, an `src`, a label that is itself a URL) is left alone by
    // the lookbehind, as is the page origin inside a picture's `blob:` src;
    // trailing sentence punctuation stays outside the link.
    .replace(/&lt;(https?:\/\/[^\s&<>\uE001]+)&gt;/g, (_m, href: string) => {
      return `<a href="${href}" target="_blank" rel="noreferrer">${href}</a>`;
    })
    .replace(/(?<![="'>\w/])(?<!blob:)(https?:\/\/[^\s<\uE001]+)/g, (m: string) => {
      let url = m;
      let tail = "";
      while (/[.,;:!?)]$/.test(url)) {
        if (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) >= (url.match(/\)/g)?.length ?? 0)) break;
        tail = url.slice(-1) + tail;
        url = url.slice(0, -1);
      }
      return `<a href="${url}" target="_blank" rel="noreferrer">${url}</a>${tail}`;
    })
    // A root-relative target stays in the app, so it gets no new tab. Only a
    // leading slash qualifies: `foo.md` beside the file means nothing once the
    // text is on a route, and is left as plain text rather than guessed at.
    // No URL, src or alt above may hold a rendered piece (U+E001): it would become markup in an attribute.
    .replace(/\[([^\]]+)\]\((\/[^\s)\uE001]*)\)/g, (_m, label: string, href: string) => {
      const safeHref = href.replace(/"/g, "&quot;");
      return `<a href="${safeHref}">${label}</a>`;
    });
}

/**
 * One formula: rendered if KaTeX is in memory, a placeholder if not. Synchronous on purpose: four
 * screens call this string builder; `Markdown` re-renders when the chunk lands.
 */
function renderMath(source: string, displayMode: boolean, renderer?: MathRenderer | null): string {
  // `undefined` means "use whatever is loaded", an explicit `null` means "render
  // the placeholder". The distinction matters because the loaded renderer is
  // module-level state: a caller that wants the not-yet-loaded path cannot say so
  // by passing nothing.
  const katex = renderer === undefined ? loadedMathRenderer() : renderer;
  if (!katex) return mathPlaceholder(source, displayMode, escapeHtml);
  return katex.renderToString(source, {
    displayMode,
    throwOnError: false,
    // Never allow TeX commands to introduce links, HTML, or external content.
    trust: false,
    // Each formula gets KaTeX's default empty macro store, so definitions never
    // leak from one encrypted note into another.
    macros: {},
  });
}

/**
 * The closing `$` of an inline formula, by the pandoc rule: it must not follow a
 * space and must not precede a digit. That keeps `$5 and $10` as two prices.
 */
export function closingDollar(s: string, from: number): number {
  for (let index = from; index < s.length; index += 1) {
    if (s[index] === "\\") {
      index += 1;
    } else if (s[index] === "$" && !/\s/.test(s[index - 1] ?? " ") && !/\d/.test(s[index + 1] ?? "")) {
      return index;
    }
  }
  return -1;
}

/** A bracketed or `$$` formula inside a paragraph: display maths, but kept inline with the text. */
function displayInline(source: string, options?: MarkdownRenderOptions): string {
  return `<span class="math-display-inline">${renderMath(source, true, options?.mathRenderer)}</span>`;
}

/** A private-use character standing in for one backslash-escaped character or code span. */
const ESCAPED = String.fromCharCode(0xe000);
/**
 * A private-use character standing in for a piece already rendered (maths, a wikilink, a code span),
 * so the text around it is formatted as one run and `**` on either side of it still pairs up.
 */
const RENDERED = String.fromCharCode(0xe001);

/** One HTML tag, open or close, with its attributes (quote-aware so unclosed quotes cannot split tags). Not `<https://…>`, `<a@b.c>` or `a < b`. */
const INLINE_TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+(?:"[^"]*"|'[^']*'|[^<>"'])*)?\/?>/y;

function trustedNonce(source: string): string {
  const bytes = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  while (source.includes(hex)) hex += "0";
  return hex;
}

/** Render inline Markdown while treating code, URLs, and escaped dollars as text. */
function inline(s: string, options?: MarkdownRenderOptions): string {
  const resolve = options?.resolveWikilink;
  const rendered: { html: string; trusted: boolean }[] = [];
  // Escaped characters wait behind a placeholder so formatText cannot read `\*` as emphasis.
  // Code spans wait there too, so the whole run is escaped in one Rust call.
  const escaped: string[] = [];
  let text = "";
  let hasHtml = false;
  const push = (html: string, trusted = false) => {
    rendered.push({ html, trusted });
    text += RENDERED;
  };

  for (let index = 0; index < s.length; index += 1) {
    // `\(…\)` is inline maths; `\[…\]` is display maths kept within the line.
    // Only after a space or an opening bracket: glued to text, as in a Google
    // Docs export's `}\[`, it is an escaped bracket.
    if (s[index] === "\\" && (s[index + 1] === "(" || s[index + 1] === "[") && /[\s([{]/.test(s[index - 1] ?? " ")) {
      const close = s[index + 1] === "(" ? "\\)" : "\\]";
      const end = s.indexOf(close, index + 2);
      const source = end === -1 ? "" : s.slice(index + 2, end);
      if (source.trim()) {
        push(
          s[index + 1] === "(" ? renderMath(source, false, options?.mathRenderer) : displayInline(source, options),
          true,
        );
        index = end + close.length - 1;
        continue;
      }
    }

    // A backslash before ASCII punctuation is that character, literally (CommonMark).
    if (s[index] === "\\" && /[!-/:-@[-`{-~]/.test(s[index + 1] ?? "")) {
      escaped.push(s[index + 1] ?? "");
      text += ESCAPED;
      index += 1;
      continue;
    }

    // `[[wikilink]]` — resolved to a note/paper link, or an offer-to-create.
    if (resolve && s[index] === "[" && s[index + 1] === "[") {
      const end = s.indexOf("]]", index + 2);
      if (end !== -1) {
        push(renderWikilink(s.slice(index + 2, end), resolve));
        index = end + 1;
        continue;
      }
    }

    if (s[index] === "`") {
      const end = s.indexOf("`", index + 1);
      if (end !== -1) {
        // Escaped with the backslash escapes below, in the same one call.
        escaped.push(s.slice(index + 1, end));
        push(`<code>${ESCAPED}</code>`);
        index = end;
        continue;
      }
    }

    // Raw HTML the caller can sanitize passes through whole; the run is cleaned below.
    if (options?.sanitizeHtml && s[index] === "<") {
      INLINE_TAG.lastIndex = index;
      const tag = INLINE_TAG.exec(s);
      if (tag) {
        push(tag[0], false);
        hasHtml = true;
        index += tag[0].length - 1;
        continue;
      }
    }

    // A URL is formatted as one unit below. Do not interpret currency or query
    // parameter dollars inside it as an equation delimiter.
    if (s.startsWith("https://", index) || s.startsWith("http://", index)) {
      const end = s.slice(index).search(/\s/);
      const url = end === -1 ? s.slice(index) : s.slice(index, index + end);
      text += url;
      index += url.length - 1;
      continue;
    }

    // `$$…$$` in the middle of a paragraph: display maths, one line.
    if (s.startsWith("$$", index)) {
      const end = s.indexOf("$$", index + 2);
      const source = end === -1 ? "" : s.slice(index + 2, end);
      if (source.trim()) {
        push(displayInline(source, options), true);
        index = end + 1;
        continue;
      }
    }

    // A `$` opens a formula only when a non-space follows it.
    if (s[index] === "$" && s[index + 1] !== "$" && !/\s/.test(s[index + 1] ?? " ")) {
      const end = closingDollar(s, index + 1);
      const source = end === -1 ? "" : s.slice(index + 1, end);
      if (source && !source.includes("\n")) {
        push(renderMath(source, false, options?.mathRenderer), true);
        index = end;
        continue;
      }
    }

    text += s[index];
  }
  const willSanitize = hasHtml && Boolean(options?.sanitizeHtml);
  const trusted: string[] = [];
  const nonce = willSanitize ? trustedNonce(s) : "";
  const stashTrusted = (pieceHtml: string): string => {
    const id = trusted.length;
    trusted.push(pieceHtml);
    // Real empty placeholder element with an unguessable per-call nonce:
    // DOMPurify escapes `"` to `&quot;` inside attributes and `<`/`>` in text
    // nodes, so the post-sanitize pattern can only ever match this real element.
    return `<span data-wf-trusted="${nonce}-${id}"></span>`;
  };

  let piece = 0;
  const formatted = text
    ? formatText(text, options, willSanitize ? stashTrusted : undefined)
    : "";
  const html = formatted.replaceAll(RENDERED, () => {
    const item = rendered[piece++];
    if (!item) return "";
    return willSanitize && item.trusted ? stashTrusted(item.html) : item.html;
  });
  let next = 0;
  const safe = escaped.length ? readyCore().escapeHtmlAll(escaped) : [];
  const out = html.replaceAll(ESCAPED, () => safe[next++] ?? "");
  if (!willSanitize || !options?.sanitizeHtml) return out;
  const sanitized = options.sanitizeHtml(out);
  if (trusted.length === 0) return sanitized;
  const tokenRe = new RegExp(`<span data-wf-trusted="${nonce}-(\\d+)"><\\/span>`, "g");
  return sanitized.replace(tokenRe, (_m, idx: string) => trusted[Number(idx)] ?? "");
}

/** The line that closes a `$$` block opened at `index`, or -1 if a blank line comes first. */
function displayBlockEnd(lines: readonly string[], index: number): number {
  for (let candidate = index + 1; candidate < lines.length; candidate += 1) {
    const trimmed = lines[candidate]!.trim();
    if (trimmed === "") return -1;
    if (trimmed.endsWith("$$")) return candidate;
  }
  return -1;
}

/** `lines` runs from the header row through the last body row. */
function renderTable(lines: readonly string[], options?: MarkdownRenderOptions): string {
  const header = splitRow(lines[0]!);
  const aligns = splitRow(lines[1]!).map(alignClass);
  const head = header.map((cell, i) => `<th${aligns[i] ?? ""}>${inline(cell, options)}</th>`).join("");
  const body = tableCells(lines.slice(2), lines[0]!.trim().startsWith("|"))
    .map((cells) => {
      // A ragged row is padded rather than dropped: one bad line in a pasted
      // spreadsheet should not take the rows around it down with it.
      const tds = header
        .map((_, i) => `<td${aligns[i] ?? ""}>${inline(cells[i] ?? "", options)}</td>`)
        .join("");
      return `<tr>${tds}</tr>`;
    })
    .join("");
  return `<table class="md-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** Render markdown prose (no fenced code blocks) to HTML. */
/** Where the comment opened at `lines[from]`, column `column`, closes: just past its `-->`. */
function commentEnd(lines: readonly string[], from: number, column: number): { line: number; column: number } | null {
  for (let at = from; at < lines.length; at += 1) {
    const close = lines[at]!.indexOf("-->", at === from ? column : 0);
    if (close !== -1) return { line: at, column: close + 3 };
  }
  return null;
}

/** A line opening an HTML block (CommonMark's block tags): raw HTML up to the next blank line. */
const HTML_BLOCK =
  /^<\/?(?:address|article|aside|blockquote|center|details|dialog|div|dl|figcaption|figure|footer|h[1-6]|header|hr|ol|p|pre|section|summary|table|ul)(?:[\s/>]|$)/i;

const LIST_ITEM = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;

/** Indent width of a list marker, a tab counting as four spaces. */
function indentWidth(lead: string): number {
  return lead.replace(/\t/g, "    ").length;
}

/**
 * A list from `lines[from]` on, with deeper-indented items nested in the item
 * above and indented plain lines joined into it. Ends at a blank line or an
 * unindented line that is not an item; `end` is the last line it used.
 */
function renderList(lines: string[], from: number, options?: MarkdownRenderOptions): { html: string; end: number } {
  const out: string[] = [];
  const stack: { tag: "ul" | "ol"; indent: number }[] = [];
  let text: string | null = null;
  const flush = () => {
    if (text !== null) out.push(inline(text, options));
    text = null;
  };
  const open = (tag: "ul" | "ol", indent: number, start: number) => {
    out.push(tag === "ol" && start !== 1 ? `<ol start="${start}">` : `<${tag}>`);
    stack.push({ tag, indent });
  };
  let index = from;
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    const item = LIST_ITEM.exec(line);
    if (!item) {
      if (line.trim() === "" || !/^\s/.test(line)) break;
      text = `${text ?? ""} ${line.trim()}`;
      continue;
    }
    const indent = indentWidth(item[1]!);
    const tag = item[2] === "-" || item[2] === "*" ? "ul" : "ol";
    const start = tag === "ol" ? Number.parseInt(item[2]!, 10) : 1;
    flush();
    while (stack.length > 1 && indent < stack[stack.length - 1]!.indent) {
      out.push(`</li></${stack.pop()!.tag}>`);
    }
    const top = stack[stack.length - 1];
    if (!top || indent > top.indent) {
      open(tag, indent, start);
    } else {
      out.push("</li>");
      if (top.tag !== tag) {
        out.push(`</${stack.pop()!.tag}>`);
        open(tag, indent, start);
      }
    }
    out.push("<li>");
    text = item[3]!;
  }
  flush();
  while (stack.length) out.push(`</li></${stack.pop()!.tag}>`);
  return { html: out.join(""), end: index - 1 };
}

export function renderProseMarkdown(md: string, options?: MarkdownRenderOptions): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let listTag: "ul" | "ol" | null = null;
  const closeList = () => {
    if (listTag) {
      out.push(`</${listTag}>`);
      listTag = null;
    }
  };
  // `start` keeps a numbered list that a blank or plain line split up counting from its
  // own numbers: without it every piece restarted at 1.
  const openList = (tag: "ul" | "ol", start = 1) => {
    if (listTag !== tag) {
      closeList();
      out.push(start === 1 ? `<${tag}>` : `<${tag} start="${start}">`);
      listTag = tag;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const trimmed = line.trim();
    // A comment opening a line is the file's bookkeeping (the ink header, page
    // markers, template regions), not prose: it renders as nothing. One that
    // never closes is left as text, so it cannot swallow the rest of the note.
    if (trimmed.startsWith("<!--")) {
      const end = commentEnd(lines, index, line.indexOf("<!--") + 4);
      if (end) {
        const rest = lines[end.line]!.slice(end.column);
        if (rest.trim() === "") {
          index = end.line;
        } else {
          lines[end.line] = rest;
          index = end.line - 1;
        }
        continue;
      }
    }
    if (options?.sanitizeHtml && HTML_BLOCK.test(trimmed)) {
      closeList();
      let end = index;
      while (end + 1 < lines.length && lines[end + 1]!.trim() !== "") end += 1;
      out.push(options.sanitizeHtml(lines.slice(index, end + 1).join("\n")));
      index = end;
      continue;
    }
    // The body may not contain `$$`: `$$a$$ and $$b$$` is two formulas, not one.
    const singleLineDisplay = /^\$\$((?:(?!\$\$)[\s\S])+)\$\$$/.exec(trimmed);
    if (singleLineDisplay) {
      closeList();
      out.push(`<div class="math-display">${renderMath(singleLineDisplay[1]!, true, options?.mathRenderer)}</div>`);
      continue;
    }
    // A display block opens with `$$` (alone, or before its first line of TeX) and
    // closes on a line ending in `$$`, never across a blank line.
    if (trimmed.startsWith("$$") && trimmed.indexOf("$$", 2) === -1) {
      const closing = displayBlockEnd(lines, index);
      if (closing !== -1) {
        closeList();
        const tex = lines.slice(index, closing + 1).join("\n").trim().slice(2, -2).trim();
        out.push(`<div class="math-display">${renderMath(tex, true, options?.mathRenderer)}</div>`);
        index = closing;
        continue;
      }
    }
    // Blockquotes and Obsidian callouts: `> [!note] Title` … `> body`.
    if (trimmed.startsWith(">")) {
      closeList();
      const quoteLines: string[] = [];
      let j = index;
      while (j < lines.length && lines[j]!.trim().startsWith(">")) {
        quoteLines.push(lines[j]!.replace(/^\s*>\s?/, ""));
        j += 1;
      }
      index = j - 1;
      const callout = /^\[!(\w+)\]\s*(.*)$/.exec(quoteLines[0] ?? "");
      if (callout) {
        const type = callout[1]!.toLowerCase();
        const title = callout[2]!.trim() || `${type[0]!.toUpperCase()}${type.slice(1)}`;
        const bodyLines = quoteLines.slice(1);
        const body = bodyLines.some((l) => l.trim())
          ? `<div class="callout-body">${renderProseMarkdown(bodyLines.join("\n"), options)}</div>`
          : "";
        out.push(
          `<div class="callout callout--${readyCore().escapeHtml(type)}"><div class="callout-title">${escapeHtml(title)}</div>${body}</div>`,
        );
      } else {
        out.push(`<blockquote>${renderProseMarkdown(quoteLines.join("\n"), options)}</blockquote>`);
      }
      continue;
    }

    // A table: the header row, its divider, and every row that follows.
    if (isTableStart(lines, index)) {
      closeList();
      let end = index + 2;
      while (end < lines.length && !endsTable(lines[end]!.trim())) end += 1;
      out.push(renderTable(lines.slice(index, end), options));
      index = end - 1;
      continue;
    }

    const h = /^(#{1,6})\s+(\S.*)$/.exec(line);
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    const oli = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (!h && (li || oli) && !options?.lineBlocks) {
      closeList();
      const list = renderList(lines, index, options);
      out.push(list.html);
      index = list.end;
    } else if (h) {
      closeList();
      // Each level is its own element: `#` is h1 … `######` is h6. markdown.css sizes them.
      const tag = `h${h[1]!.length}`;
      out.push(`<${tag} id="${readyCore().escapeHtml(readyCore().headingSlug(h[2]!))}">${inline(h[2]!, options)}</${tag}>`);
    } else if (li) {
      openList("ul");
      out.push(`<li>${inline(li[1]!, options)}</li>`);
    } else if (oli) {
      openList("ol", Number(oli[1]));
      out.push(`<li>${inline(oli[2]!, options)}</li>`);
    } else if (line.trim() === "") {
      closeList();
    } else {
      closeList();
      // Obsidian block id: trailing ` ^blockid` becomes an element id for `[[Note#^blockid]]`.
      const blockMatch = /^(.*)\s\^([A-Za-z0-9_-]+)\s*$/.exec(line);
      if (blockMatch) {
        const text = blockMatch[1]!;
        const blockId = blockMatch[2]!;
        out.push(`<p id="^${readyCore().escapeHtml(blockId)}">${inline(text, options)}</p>`);
      } else {
        out.push(`<p>${inline(line, options)}</p>`);
      }
    }
  }
  closeList();
  return out.join("");
}

/** One line of markdown (a title): bold, italics, code, links, maths; no blocks. */
export function renderInlineMarkdown(md: string, options?: MarkdownRenderOptions): string {
  return inline(md, options);
}

/**
 * The maths renderer to hand the engine: the caller's, the loaded KaTeX, or null
 * (placeholders) while it loads.
 */
function useMathRenderer(text: string, options?: MarkdownRenderOptions): MathRenderer | null {
  // Maths is rendered on the second pass: the first emits placeholders, this
  // effect fetches KaTeX — only if the text contains any — and the state change
  // re-renders with the real thing. That is what keeps 75 KB of KaTeX out of the
  // six routes this component is reachable from; see `math-renderer`.
  const [mathReady, setMathReady] = useState(() => loadedMathRenderer() !== null);

  useEffect(() => {
    if (mathReady || !readyCore().containsMath(text)) return;
    let cancelled = false;
    void loadMathRenderer()
      .then(() => {
        if (!cancelled) setMathReady(true);
      })
      // A chunk that will not load is not something the reader can act on: the
      // placeholder stays, showing the TeX they wrote.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [text, mathReady]);

  // The renderer is chosen here rather than left to `renderMath`'s fallback, so
  // that `mathReady` is a dependency the render genuinely reads. Reaching for the
  // module-level cache inside the memo would behave the same and leave the
  // dependency invisible — to a reader and to the lint rule both.
  return options?.mathRenderer !== undefined ? options.mathRenderer : mathReady ? loadedMathRenderer() : null;
}

/** Simple synchronous renderer (logbook, paper summaries — no highlighting). */
export function Markdown({
  children,
  className,
  options,
}: {
  children: string;
  className?: string;
  options?: MarkdownRenderOptions;
}) {
  const mathRenderer = useMathRenderer(children, options);
  // One object per text, for the reason `ShikiMarkdown` gives: a fresh object
  // makes React rewrite the body, and a rewrite mid-click loses the click.
  const markup = useMemo(
    () => ({ __html: renderFencedMarkdown(children, { ...options, mathRenderer }) }),
    [children, options, mathRenderer],
  );
  const ref = useModCodeBlocks(markup);
  return <div ref={ref} className={className ? `markdown ${className}` : "markdown"} dangerouslySetInnerHTML={markup} />;
}

/**
 * Fills the mod code-block placeholders in the element after each new body;
 * returns the ref to put on that element.
 */
export function useModCodeBlocks(body: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? mountCodeBlocks(ref.current) : undefined), [body]);
  return ref;
}

/** One line of user text (a title) through the same engine, as a span so it fits in a heading or a button. */
export function MarkdownInline({ children, options }: { children: string; options?: MarkdownRenderOptions }) {
  const mathRenderer = useMathRenderer(children, options);
  const markup = useMemo(
    () => ({ __html: renderInlineMarkdown(children, { ...options, mathRenderer }) }),
    [children, options, mathRenderer],
  );
  return <span className="markdown-inline" dangerouslySetInnerHTML={markup} />;
}

const FENCE_RE = /```([^\n]*)\n([\s\S]*?)```/g;

/** One run of prose, or one fenced code block with its info string. */
export type FenceSegment =
  | { kind: "prose"; text: string }
  | { kind: "fence"; info: string; code: string };

/**
 * Splits markdown into prose and fenced-code segments, in document order.
 * Synchronous, so the async highlight pass never holds a matcher across an await.
 */
export function splitFences(md: string): FenceSegment[] {
  const segments: FenceSegment[] = [];
  let lastIndex = 0;
  const fence = fenceMatcher();
  let match: RegExpExecArray | null;
  while ((match = fence.exec(md)) !== null) {
    if (match.index > lastIndex) segments.push({ kind: "prose", text: md.slice(lastIndex, match.index) });
    segments.push({ kind: "fence", info: match[1] ?? "", code: match[2] ?? "" });
    lastIndex = fence.lastIndex;
  }
  if (lastIndex < md.length) segments.push({ kind: "prose", text: md.slice(lastIndex) });
  return segments;
}

/**
 * A fresh matcher per render: a `g` regex keeps its position on the object, and the highlight pass awaits
 * between matches, so concurrent renders advanced each other's cursor (prose rendered twice).
 */
function fenceMatcher(): RegExp {
  return new RegExp(FENCE_RE.source, FENCE_RE.flags);
}

/**
 * Synchronous full render: prose through `renderProseMarkdown`, fenced code as
 * a plain escaped `<pre>` (no highlighting). For surfaces that must render in one
 * pass with no async highlight round trip, such as the ink sheet's text layer.
 */
export function renderMarkdownPlain(md: string, options?: MarkdownRenderOptions): string {
  return renderFencedMarkdown(md, { ...options, lineBlocks: true });
}

/** Prose through `renderProseMarkdown`, each fenced block as an escaped `<pre class="md-code">`. */
function renderFencedMarkdown(md: string, options?: MarkdownRenderOptions): string {
  return splitFences(md)
    .map((segment) => {
      if (segment.kind === "prose") return renderProseMarkdown(segment.text, options);
      return fenceHtml(segment.info, segment.code, () => {
        const lang = segment.info.trim().split(/\s+/)[0] ?? "";
        const langAttr = lang ? ` data-lang="${readyCore().escapeHtml(lang)}"` : "";
        return `<pre class="md-code"${langAttr}><code>${escapeHtml(segment.code)}</code></pre>`;
      });
    })
    .join("");
}

/** Split markdown into prose and fenced-code segments for highlighted display. */
export async function renderMarkdownWithShiki(
  md: string,
  mode: "light" | "dark",
  highlight: (code: string, info: string, mode: "light" | "dark") => Promise<string>,
  options?: MarkdownRenderOptions,
): Promise<string> {
  // This path is already async, so it can wait for KaTeX instead of leaving
  // placeholders: the reader asked for a rendered document, and the chunk is
  // already being fetched by then on any surface with maths in it. Only when
  // there is maths, and only when the caller did not bring its own renderer.
  if (!options?.mathRenderer && readyCore().containsMath(md)) {
    await loadMathRenderer().catch(() => undefined);
  }

  const parts: string[] = [];
  for (const segment of splitFences(md)) {
    parts.push(
      segment.kind === "prose"
        ? renderProseMarkdown(segment.text, options)
        : await fenceHtml(segment.info, segment.code, () => highlight(segment.code, segment.info, mode)),
    );
  }
  return parts.join("");
}
