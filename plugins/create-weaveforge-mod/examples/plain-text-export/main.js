// Example mod: an exporter. A note's right-click menu gets "Export as Plain text".

/**
 * `markdown` without its marks: headings, lists, quotes, emphasis, links and code.
 * A fenced block keeps its code as written; only its fence lines go.
 */
export function toPlainText(markdown) {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const fence = /^(`{3,}|~{3,})[^\n]*\n?([\s\S]*?)^\1[ \t]*$/gm;
  let out = "";
  let last = 0;
  for (const match of normalized.matchAll(fence)) {
    out += stripMarks(normalized.slice(last, match.index));
    out += match[2].replace(/\n$/, "");
    last = match.index + match[0].length;
  }
  out += stripMarks(normalized.slice(last));
  return out;
}

function stripMarks(markdown) {
  return markdown
    .split("\n")
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""),
    )
    .join("\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1");
}

/** @param {import("@weaveforge/mod-api").ModApi} api */
export function onload(api) {
  api.files.registerExporter({
    id: "txt",
    label: "Plain text",
    extension: ".txt",
    export: (note) => `${note.title}\n\n${toPlainText(note.body).trimEnd()}\n`,
  });
}
