/**
 * Renames a note's legacy ULID stroke pages (`01J….inkb`) to `page-<n>.inkb`,
 * in reading order, and rewrites ink.json's `ink-page-order` to match.
 *
 * Copy, read back, record, then remove: each copy reads back before ink.json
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
  if ((await fs.stat(dir))?.kind !== "dir") return false;
  const core = readyCore();
  const present = (await fs.list(dir))
    .filter((entry) => entry.kind === "file" && entry.path.endsWith(INK_CHUNK_EXT))
    .map((entry) => entry.path.slice(entry.path.lastIndexOf("/") + 1, -INK_CHUNK_EXT.length))
    .filter((id) => core.isInkChunkId(id));
  const legacy = present.filter((id) => !id.startsWith(PAGE));
  if (legacy.length === 0) return false;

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
  const order = core.composeInkPageOrder(declared, present);

  const path = (id: string) => `${dir}/${id}${INK_CHUNK_EXT}`;
  const pages = present.filter((id) => id.startsWith(PAGE));
  const cache = new Map<string, Uint8Array>();
  const bytesOf = async (id: string) => {
    let bytes = cache.get(id);
    if (!bytes) cache.set(id, (bytes = await fs.readFile(path(id))));
    return bytes;
  };
  const claimed = new Set<string>();
  const renamed = new Map<string, string>();
  for (const id of order) {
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
      target = core.nextInkChunkId(pages);
      await fs.writeFile(path(target), bytes);
      if (!sameBytes(await fs.readFile(path(target)), bytes)) throw new Error(`${path(target)} did not read back as written.`);
      pages.push(target);
      cache.set(target, bytes);
    }
    claimed.add(target);
    renamed.set(id, target);
  }

  if (record && meta !== undefined) {
    const next = [...new Set(order.map((id) => renamed.get(id) ?? id))];
    const text = `${JSON.stringify({ ...record, [ORDER]: next }, null, 2)}\n`;
    const metaPath = `${dir}/ink.json`;
    if (text !== meta) {
      if (!fs.writeTextIf || !(await fs.writeTextIf(metaPath, text, meta))) {
        throw new Error(`${metaPath} changed on disk; its pages are renamed on a later load.`);
      }
      if ((await fs.readText(metaPath)) !== text) throw new Error(`${metaPath} did not read back as written.`);
    }
  }
  for (const [id, target] of renamed) {
    if (sameBytes(await fs.readFile(path(target)), await bytesOf(id))) await fs.remove(path(id));
  }
  return true;
}
