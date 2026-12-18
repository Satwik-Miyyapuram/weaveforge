/**
 * Renames legacy ULID stroke pages (`01J….inkb`) to `page-<n>.inkb`, in
 * reading order, and rewrites whatever names them to match: a note's ink.json,
 * or the header in a paper's or an old `.ink.md`'s own text.
 *
 * Copy, read back, record, then remove: each copy reads back before anything
 * names it, and an old file goes only once a page holds its exact bytes. A
 * stop part way loses nothing, and the next load finishes the job: an old page
 * whose bytes a page already holds reuses that page instead of copying again.
 */
import { INK_CHUNK_EXT, type IWorkspaceFs } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";

const ORDER = "ink-page-order";
const PAGE = "page-";

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Renames the legacy pages in `dir`. `meta` is the ink.json text beside them
 * (undefined when there is none); it is rewritten only while it still says
 * `meta`. True when anything changed on disk.
 */
export async function renameLegacyInkPages(fs: IWorkspaceFs, dir: string, meta: string | undefined): Promise<boolean> {
  let record: Record<string, unknown> | null = null;
  if (meta !== undefined) {
    try {
      const parsed: unknown = JSON.parse(meta);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) record = parsed as Record<string, unknown>;
    } catch {
      // Unreadable below.
    }
    // An ink.json that does not read could still name these pages: leave them for the user.
    if (!record) return false;
  }
  const raw = record?.[ORDER];
  const declared = Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
  return renamePages(fs, dir, declared, async (renamed, order) => {
    if (!record || meta === undefined) return;
    const next = [...new Set(order.map((id) => renamed.get(id) ?? id))];
    const text = `${JSON.stringify({ ...record, [ORDER]: next }, null, 2)}\n`;
    if (text !== meta) await writeChecked(fs, `${dir}/ink.json`, text, meta);
  });
}

/**
 * Renames the legacy pages in `dir` of a file that names them in its own
 * text: a paper's ink header (in its body and its `summary:`) or an old
 * `.ink.md`'s. Every old name in the text becomes the new one; the file is
 * rewritten only while it still reads `file.text`. True when anything changed.
 */
export async function renameLegacyInkPagesNamedIn(fs: IWorkspaceFs, dir: string, file: { path: string; text: string }): Promise<boolean> {
  const core = readyCore();
  const declared: string[] = [];
  for (const m of file.text.matchAll(/ink-page-order[=:]\s*\[?([A-Za-z0-9, -]*)/g)) {
    for (const id of m[1]!.split(/[\s,]+/)) if (core.isInkChunkId(id) && !declared.includes(id)) declared.push(id);
  }
  return renamePages(fs, dir, declared, async (renamed) => {
    let text = file.text;
    for (const [id, page] of renamed) text = text.split(id).join(page);
    if (text !== file.text) await writeChecked(fs, file.path, text, file.text);
  });
}

async function writeChecked(fs: IWorkspaceFs, path: string, text: string, expected: string): Promise<void> {
  if (!fs.writeTextIf || !(await fs.writeTextIf(path, text, expected))) {
    throw new Error(`${path} changed on disk; its pages are renamed on a later load.`);
  }
  if ((await fs.readText(path)) !== text) throw new Error(`${path} did not read back as written.`);
}

/**
 * Copies each legacy page in `dir` to `page-<n>` in reading order, calls
 * `record` to name the new pages wherever the old ones were named, then
 * removes each old page a new one holds the bytes of.
 */
async function renamePages(
  fs: IWorkspaceFs,
  dir: string,
  declared: readonly string[],
  record: (renamed: ReadonlyMap<string, string>, order: readonly string[]) => Promise<void>,
): Promise<boolean> {
  if ((await fs.stat(dir))?.kind !== "dir") return false;
  const core = readyCore();
  const present = (await fs.list(dir))
    .filter((entry) => entry.kind === "file" && entry.path.endsWith(INK_CHUNK_EXT))
    .map((entry) => entry.path.slice(entry.path.lastIndexOf("/") + 1, -INK_CHUNK_EXT.length))
    .filter((id) => core.isInkChunkId(id));
  const legacy = present.filter((id) => !id.startsWith(PAGE));
  // A declared old page with no file is a blank page: it takes a new name too, with nothing to copy.
  const blank = declared.filter((id) => !id.startsWith(PAGE) && !present.includes(id) && core.isInkChunkId(id));
  if (legacy.length === 0 && blank.length === 0) return false;
  const order = core.composeInkPageOrder([...declared], present);

  const path = (id: string) => `${dir}/${id}${INK_CHUNK_EXT}`;
  const pages = present.filter((id) => id.startsWith(PAGE));
  // Every name a page holds, with or without a file, so a new name is never one already in use.
  const names = [...new Set([...pages, ...declared.filter((id) => id.startsWith(PAGE))])];
  const cache = new Map<string, Uint8Array>();
  const bytesOf = async (id: string) => {
    let bytes = cache.get(id);
    if (!bytes) cache.set(id, (bytes = await fs.readFile(path(id))));
    return bytes;
  };
  const claimed = new Set<string>();
  const renamed = new Map<string, string>();
  for (const id of order) {
    if (blank.includes(id)) {
      const target = core.nextInkChunkId(names);
      names.push(target);
      renamed.set(id, target);
      continue;
    }
    if (!legacy.includes(id)) continue;
    const bytes = await bytesOf(id);
    // A page that already holds these bytes from an earlier, stopped run. Two
    // pages the note declares are two pages, even when they are alike (blank).
    let target: string | undefined;
    for (const page of pages) {
      if (claimed.has(page) || (declared.includes(id) && declared.includes(page))) continue;
      if (sameBytes(await bytesOf(page), bytes)) {
        target = page;
        break;
      }
    }
    if (!target) {
      target = core.nextInkChunkId(names);
      await fs.writeFile(path(target), bytes);
      if (!sameBytes(await fs.readFile(path(target)), bytes)) throw new Error(`${path(target)} did not read back as written.`);
      pages.push(target);
      names.push(target);
      cache.set(target, bytes);
    }
    claimed.add(target);
    renamed.set(id, target);
  }

  await record(renamed, order);
  for (const [id, target] of renamed) {
    if (blank.includes(id)) continue;
    if (sameBytes(await fs.readFile(path(target)), await bytesOf(id))) await fs.remove(path(id));
  }
  return true;
}
