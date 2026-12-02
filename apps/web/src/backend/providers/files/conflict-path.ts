/**
 * Conflict copy names, one scheme everywhere (as `conflict_copy_path` in
 * crates/wf-core/src/sync/folder_layout.rs): `<stem> (conflict YYYY-MM-DD)<ext>`,
 * then `<stem> (conflict YYYY-MM-DD 2)<ext>`, ...
 */

/**
 * Extensions that name a file's kind; a copy's suffix goes before them, so the copy keeps its kind. A note's
 * copy is a note of its own, so it is not matched by COPY_SUFFIX below.
 */
const KIND_EXTENSIONS = [".note.md", ".paper.md", ".ink.md", ".annotations.json"];

/** A copy: " (conflict <day>[ N])" before the extension; also the older " (conflict)" and " (conflict N)". */
const COPY_SUFFIX = / \(conflict(?: \d{4}-\d{2}-\d{2})?(?: \d+)?\)(\.paper\.md|\.ink\.md|\.annotations\.json|\.[^./]*)?$/;
/** The web clone's older copies: `<name>.conflict-<stamp>[-N]<ext>`. */
const OLD_WEB_SUFFIX = /\.conflict-\d{8}T\d{6}Z(?:-\d+)?((?:\.[^./]+)*)$/;

/** `2026-12-02`: the UTC day of `ms`, as a copy's name carries it. */
export function dayStamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** `path` split into stem and extension; a kind extension stays whole, a dot in a folder or a leading dot is none. */
function splitExtension(path: string): [string, string] {
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const kind = KIND_EXTENSIONS.find((ext) => name.length > ext.length && name.endsWith(ext));
  if (kind) return [path.slice(0, -kind.length), kind];
  const dot = path.lastIndexOf(".");
  return dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ""];
}

/** The `n`th (from 1) conflict copy of `path` made on `day`. */
export function conflictCopyPath(path: string, day: string, n: number): string {
  const [stem, ext] = splitExtension(path);
  return `${stem} (conflict ${day}${n > 1 ? ` ${n}` : ""})${ext}`;
}

/** The original path a conflict copy belongs to, or null when the path is not a conflict copy. */
export function conflictBasePath(path: string): string | null {
  const m = COPY_SUFFIX.exec(path) ?? OLD_WEB_SUFFIX.exec(path);
  if (!m) return null;
  return path.slice(0, m.index) + (m[1] ?? "");
}
