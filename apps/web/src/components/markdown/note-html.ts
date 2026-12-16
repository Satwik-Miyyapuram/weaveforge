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

let purifier: ReturnType<typeof DOMPurify> | null = null;

function notePurifier(): ReturnType<typeof DOMPurify> {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "style" && /url\s*\(|expression\s*\(/i.test(data.attrValue)) data.keepAttr = false;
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
