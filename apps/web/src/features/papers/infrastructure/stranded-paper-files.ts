import type { IWorkspaceFs, WorkspaceStat } from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";
import type { AppLogInput } from "@/lib/error-report/app-log";
import { moveToTrash } from "@/lib/workspace-trash";
import { readLegacyIdMap } from "./paper-id-map";

/**
 * A paper moved to another project before its id was dropped left its PDF and HTML behind as
 * `<project>/papers/pdf/<old id>.pdf` (and `papers/html/<old id>.html`). The project's id map names
 * each old id's paper; this copies a stranded file beside that paper when it has none, reads the copy
 * back, and moves every old-id copy holding the same bytes, in any project, to the trash. A copy
 * with other bytes stays and is reported; an id the map does not name, or a paper stamped with an id
 * again, is left alone.
 */
export async function moveStrandedPaperFiles(
  fs: IWorkspaceFs,
  root: string,
  report: (entry: AppLogInput) => void,
): Promise<void> {
  const ids = await readLegacyIdMap(fs, root);
  if (Object.keys(ids).length === 0) return;
  const core = typedCore();
  const kinds = [
    { ext: "pdf", pathOf: (key: string, at: string) => core.paperPdfPath(key, at) },
    { ext: "html", pathOf: (key: string, at: string) => core.paperHtmlPath(key, at) },
  ];
  const projects = ["", ...(await fs.list("")).filter((e) => e.kind === "dir" && !nameOf(e.path).startsWith(".")).map((e) => e.path)];
  for (const kind of kinds) {
    const found = new Map<string, string[]>();
    const dirs: string[] = [];
    for (const project of projects) {
      const dir = parentOf(kind.pathOf("_", project));
      if ((await fs.stat(dir))?.kind !== "dir") continue;
      dirs.push(dir);
      for (const entry of await fs.list(dir)) {
        const id = nameOf(entry.path).slice(0, -(kind.ext.length + 1));
        if (entry.kind !== "file" || !entry.path.endsWith(`.${kind.ext}`) || !Object.hasOwn(ids, id)) continue;
        found.set(id, [...(found.get(id) ?? []), entry.path]);
      }
    }
    for (const [id, copies] of found) {
      try {
        await settle(fs, ids[id]!, kind.pathOf(ids[id]!, root), copies, report);
      } catch (error) {
        report({
          level: "warn",
          source: "papers",
          message: `Old ${kind.ext.toUpperCase()} files kept for ${ids[id]}`,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const dir of dirs) await removeIfEmpty(fs, dir);
  }
}

const ID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|html)$/i;

/**
 * An id-named `papers/pdf/<id>.pdf` (or `papers/html/<id>.html`) left in any project that no id map
 * names: it goes to the trash when a paper's own file (`<project>/papers/<name>.pdf`) holds the same
 * bytes and no paper names the id any more (a share key keeps its file). One with no copy is kept
 * and reported.
 */
export async function trashCopiedIdFiles(fs: IWorkspaceFs, report: (entry: AppLogInput) => void): Promise<void> {
  const core = typedCore();
  const projects = ["", ...(await fs.list("")).filter((e) => e.kind === "dir" && !nameOf(e.path).startsWith(".")).map((e) => e.path)];
  const idFiles: WorkspaceStat[] = [];
  const dirs: string[] = [];
  for (const project of projects) {
    for (const dir of [parentOf(core.paperPdfPath("_", project)), parentOf(core.paperHtmlPath("_", project))]) {
      if ((await fs.stat(dir))?.kind !== "dir") continue;
      dirs.push(dir);
      for (const entry of await fs.list(dir)) if (entry.kind === "file" && ID_FILE.test(nameOf(entry.path))) idFiles.push(entry);
    }
  }
  if (!idFiles.length) return;
  const paperFiles: string[] = [];
  const own: WorkspaceStat[] = [];
  for (const project of projects) {
    const dir = project ? `${project}/papers` : "papers";
    if ((await fs.stat(dir))?.kind !== "dir") continue;
    for (const entry of await fs.list(dir)) {
      if (entry.kind !== "file") continue;
      if (entry.path.endsWith(".paper.md")) paperFiles.push(entry.path);
      else if (/\.(pdf|html)$/i.test(entry.path)) own.push(entry);
    }
  }
  // Only a file with a same-size copy can go; a kept share-key file alone costs no reads on each open.
  if (!idFiles.some((file) => own.some((kept) => kept.size === file.size))) return;
  const papers: string[] = [];
  // A `mergedFrom` list records ids a merge folded in; it names no file.
  for (const path of paperFiles) papers.push((await fs.readText(path).catch(() => "")).replace(/"mergedFrom"\s*:\s*\[[^\]]*\]/g, ""));
  for (const { path, size } of idFiles) {
    const id = nameOf(path).replace(/\.[^.]+$/, "");
    if (papers.some((text) => text.includes(id))) continue;
    try {
      if (await hasCopy(fs, path, size, own)) await moveToTrash(fs, path, Date.now());
      else report({ level: "warn", source: "papers", message: `Old paper file kept: no paper holds a copy of ${path}.` });
    } catch (error) {
      report({ level: "warn", source: "papers", message: `Old paper file kept: ${path}`, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const dir of dirs) await removeIfEmpty(fs, dir);
}

/** Whether a file in `own` holds `path`'s bytes; reads only files of the same size, stopping at the first match. */
async function hasCopy(fs: IWorkspaceFs, path: string, size: number, own: readonly WorkspaceStat[]): Promise<boolean> {
  let bytes: Uint8Array | undefined;
  for (const candidate of own) {
    if (candidate.size !== size) continue;
    bytes ??= await fs.readFile(path);
    if (sameBytes(await fs.readFile(candidate.path), bytes)) return true;
  }
  return false;
}

/** Puts the first copy at `target` when the paper has none there, then trashes every copy holding the target's bytes. */
async function settle(
  fs: IWorkspaceFs,
  paper: string,
  target: string,
  copies: string[],
  report: (entry: AppLogInput) => void,
): Promise<void> {
  if (!(await fs.stat(paper))) return;
  // Stamped with the id again (a share, or a drop still owed): the id-keyed files are its own.
  if ((typedCore().paperRowFromFile(await fs.readText(paper)) as { id?: unknown }).id) return;
  if (!(await fs.stat(target))) {
    const bytes = await fs.readFile(copies[0]!);
    await fs.writeFile(target, bytes);
    if (!sameBytes(bytes, await fs.readFile(target))) throw new Error(`${target} did not read back as written.`);
  }
  const kept = await fs.readFile(target);
  for (const copy of copies) {
    if (sameBytes(kept, await fs.readFile(copy))) {
      await moveToTrash(fs, copy, Date.now());
      continue;
    }
    report({ level: "warn", source: "papers", message: `Old paper file kept: ${copy} differs from ${target}.` });
  }
}

async function removeIfEmpty(fs: IWorkspaceFs, dir: string): Promise<void> {
  try {
    if ((await fs.list(dir)).length === 0) await fs.remove(dir, { recursive: true });
  } catch {
    // An empty folder left behind holds nothing.
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
