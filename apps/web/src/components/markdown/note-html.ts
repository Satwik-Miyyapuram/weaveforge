/**
 * Clean raw HTML written in a note before it renders — browser only.
 *
 * Notes may hold HTML as Obsidian allows (`<kbd>`, `<details>`, `<span style>`,
 * `<img width>`). DOMPurify removes scripts, event handlers, frames, forms and
 * `javascript:` links; the forbidden tags are the paper reader's. A style that
 * loads a URL is dropped so a note cannot fetch from the network by itself.
 */

import DOMPurify from "dompurify";
import { readyCore } from "@/lib/rust-core";

/** The web schemes plus `blob:`, the URLs a note's own pictures resolve to. */
const ALLOWED_URI = /^(?:(?:https?|mailto|tel|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

/**
 * Safe inline CSS properties allowed in note HTML. Blocks overlay/positioning
 * (`position`, `z-index`, `inset`, `top/left/right/bottom`, `transform`) and
 * external resource/script loads (`url()`, `expression()`, `@import`, escapes).
 */
const ALLOWED_CSS_PROPS = new Set([
  "color",
  "background-color",
  "font-size",
  "font-weight",
  "font-style",
  "font-family",
  "text-align",
  "text-decoration",
  "text-transform",
  "line-height",
  "letter-spacing",
  "vertical-align",
  "white-space",
  "word-break",
  "overflow-wrap",
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin-inline",
  "margin-block",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-inline",
  "padding-block",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-color",
  "border-style",
  "border-width",
  "border-radius",
  "opacity",
  "list-style-type",
]);

const UNSAFE_CSS_VALUE =
  /\\|url\s*\(|image-set\s*\(|-webkit-image-set\s*\(|image\s*\(|cross-fade\s*\(|src\s*\(|element\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|javascript\s*:|\/\*|https?:|\/\//i;

export function sanitizeInlineStyle(raw: string): string {
  const safe: string[] = [];
  for (const decl of raw.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop) || !val || UNSAFE_CSS_VALUE.test(val)) continue;
    safe.push(`${prop}: ${val}`);
  }
  return safe.join("; ");
}

let purifier: ReturnType<typeof DOMPurify> | null = null;

function notePurifier(): ReturnType<typeof DOMPurify> {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName !== "style") return;
    const cleaned = sanitizeInlineStyle(data.attrValue);
    if (!cleaned) data.keepAttr = false;
    else data.attrValue = cleaned;
  });
  purifier.addHook("afterSanitizeAttributes", (node) => {
    if (node.hasAttribute?.("target")) {
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  return purifier;
}

export function sanitizeNoteHtml(html: string): string {
  return notePurifier().sanitize(html, {
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    FORBID_TAGS: readyCore().paperHtmlForbidTags(),
    FORBID_ATTR: ["srcset", "formaction", "ping"],
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    ADD_ATTR: ["target"],
  });
}
