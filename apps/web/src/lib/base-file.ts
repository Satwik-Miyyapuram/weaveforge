import { rawFileExtension } from "@/lib/file-views";

/**
 * The part of Obsidian's `.base` format WeaveForge reads: the `filters: and:`
 * list's `file.hasTag`, `file.inFolder` and `file.name.contains` lines.
 */
export interface BaseFilter {
  kind: "tag" | "folder" | "name";
  value: string;
}

const FILTER_RE = /^\s*-\s*file\.(hasTag|inFolder|name\.contains)\(\s*"([^"]*)"\s*\)\s*$/;
const KIND: Record<string, BaseFilter["kind"]> = { hasTag: "tag", inFolder: "folder", "name.contains": "name" };

export function parseBaseFilters(text: string): BaseFilter[] {
  const out: BaseFilter[] = [];
  let inFilters = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inFilters = /^filters\s*:/.test(line);
    if (!inFilters) continue;
    const m = FILTER_RE.exec(line);
    if (m) out.push({ kind: KIND[m[1]!]!, value: m[2]! });
  }
  return out;
}

interface BaseDoc {
  kind: string;
  title: string;
  path: string;
  body: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A `#tag` in the text, or the tag in the front matter's `tags`. */
function hasTag(body: string, tag: string): boolean {
  const t = escapeRe(tag.replace(/^#/, ""));
  if (new RegExp(`(^|\\s)#${t}(?![\\w/-])`, "m").test(body)) return true;
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body)?.[1] ?? "";
  return new RegExp(`^tags\\s*:.*[\\[,\\s]${t}(?:[\\],\\s]|$)`, "m").test(front) || new RegExp(`^\\s*-\\s*${t}\\s*$`, "m").test(front);
}

/** The notes (not raw files) matching every filter, in title order. */
export function baseRows<T extends BaseDoc>(docs: readonly T[], filters: readonly BaseFilter[]): T[] {
  return docs
    .filter((d) => d.kind === "vault_page" && rawFileExtension(d.path) === undefined)
    .filter((d) =>
      filters.every((f) =>
        f.kind === "tag"
          ? hasTag(d.body, f.value)
          : f.kind === "folder"
            ? d.path.startsWith(`${f.value.replace(/\/$/, "")}/`)
            : d.title.toLowerCase().includes(f.value.toLowerCase()),
      ),
    )
    .sort((a, b) => a.title.localeCompare(b.title));
}
