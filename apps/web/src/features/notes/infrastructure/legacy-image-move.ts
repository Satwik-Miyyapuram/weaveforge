/**
 * Moves pictures stored the pre-0.9.10 way, `assets/notes/<user>/<page>/<uuid>.<ext>`,
 * into the ink folder of each note or canvas that shows them, as `image-<n>.<ext>`
 * (see note-image-paths.ts), and rewrites the refs: a note links its copy
 * relative to itself, a canvas names it by `vault:` workspace path. A paper's
 * pictures, `assets/paper-images/<user>/<paper>/<file>` named by `paperimg:`,
 * move the same way into its `.paper.ink` folder.
 *
 * Copy, read back, rewrite, then trash: a copy reads back before a file names
 * it, and an old picture goes to the trash only once no file still names it. A
 * stop part way loses nothing: a copy already holding the bytes is reused.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { encodeImagePath, nextImageName, noteImageDir } from "@/features/vault/infrastructure/note-image-paths";
import { moveToTrash } from "@/lib/workspace-trash";

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const EXT = "(?:webp|png|jpe?g|gif|svg|avif)";
/** `](vault:<user>/<page path>/<uuid>.<ext>)`: the page path may hold raw spaces and parentheses. */
const NOTE_VAULT_REF = new RegExp(`\\]\\(vault:(${UUID}/[^\\n]*?/${UUID}\\.${EXT})\\)`, "g");
/** `](../../assets/notes/<user>/…)`, as notes exported before 0.9.7 spell it. */
const NOTE_RELATIVE_REF = new RegExp(`\\]\\(((?:\\.\\./)*)assets/notes/(${UUID}/[^\\n]*?/${UUID}\\.${EXT})\\)`, "g");
/** A canvas picture node: `"file": "vault:<user>/<page path>/<uuid>.<ext>"`. */
const CANVAS_VAULT_REF = new RegExp(`"vault:(${UUID}/[^"\\n]*?/${UUID}\\.${EXT})"`, "g");
/** A paper picture: `](paperimg:<user>/<paper>/<file>.<ext>)`, the file a uuid (`.full`) or a chart name. */
const PAPER_REF = new RegExp(`\\]\\(paperimg:(${UUID}/${UUID}/[^)\\s/]+\\.${EXT})\\)`, "g");
/** The same picture as an exported paper body links it: `](../../assets/papers/<user>/<paper>/<file>)`. */
const PAPER_RELATIVE_REF = new RegExp(`\\]\\((?:\\.\\./)*assets/papers/(${UUID}/${UUID}/[^)\\s/]+\\.${EXT})\\)`, "g");
const PAPER = ".paper.md";
const FULL = /\.full\.[^./]+$/;

export interface LegacyImageFile {
  path: string;
  text: string;
}

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const join = (...parts: string[]) => parts.filter(Boolean).join("/");

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Where an old picture might be: under the note's project, the page's project, or the workspace root; a paper's under its project or the root. */
function candidates(file: string, stored: string, relativeDir: string | null): string[] {
  if (relativeDir !== null) return [join(relativeDir, "assets/notes", stored)];
  const paper = file.endsWith(PAPER);
  const bucket = paper ? "assets/paper-images" : "assets/notes";
  const page = stored.slice(stored.indexOf("/") + 1);
  const roots = paper ? [file.split("/")[0]!, ""] : [file.split("/")[0]!, page.split("/")[0]!, ""];
  return [...new Set(roots.flatMap((root) => [stored, decoded(stored)].map((p) => join(root, bucket, p))))];
}

/** `dir` climbed `hops` times, or null when it climbs out of the workspace. */
function climb(dir: string, hops: number): string | null {
  const parts = dir ? dir.split("/") : [];
  return hops > parts.length ? null : parts.slice(0, parts.length - hops).join("/");
}

interface Ref {
  whole: string;
  source: string;
}

function refsOf(file: LegacyImageFile): Ref[] {
  const refs: Ref[] = [];
  if (file.path.endsWith(".canvas")) {
    for (const m of file.text.matchAll(CANVAS_VAULT_REF)) refs.push({ whole: m[0], source: m[1]! });
    return refs;
  }
  if (file.path.endsWith(PAPER)) {
    for (const m of file.text.matchAll(PAPER_REF)) refs.push({ whole: m[0], source: m[1]! });
    for (const m of file.text.matchAll(PAPER_RELATIVE_REF)) refs.push({ whole: m[0], source: m[1]! });
    return refs;
  }
  for (const m of file.text.matchAll(NOTE_VAULT_REF)) refs.push({ whole: m[0], source: m[1]! });
  for (const m of file.text.matchAll(NOTE_RELATIVE_REF)) {
    const base = climb(parentOf(file.path), m[1]!.length / 3);
    if (base !== null) refs.push({ whole: m[0], source: `${base}\u0000${m[2]!}` });
  }
  return refs;
}

async function locate(fs: IWorkspaceFs, file: string, source: string): Promise<string | null> {
  const [relativeDir, stored] = source.includes("\u0000") ? source.split("\u0000") : [null, source];
  for (const path of candidates(file, stored!, relativeDir ?? null)) {
    if ((await fs.stat(path).catch(() => null))?.kind === "file") return path;
  }
  return null;
}

/** The image in `dir` that already holds `bytes`, or a new `image-<n>` copy that reads back. */
async function copyInto(fs: IWorkspaceFs, dir: string, bytes: Uint8Array, ext: string): Promise<string> {
  await fs.mkdirp(dir);
  const names = (await fs.list(dir)).filter((e) => e.kind === "file").map((e) => e.path.slice(e.path.lastIndexOf("/") + 1));
  for (const name of names) {
    if (/^image-\d+\./.test(name) && sameBytes(await fs.readFile(`${dir}/${name}`), bytes)) return `${dir}/${name}`;
  }
  const path = `${dir}/${nextImageName(names, ext)}`;
  await fs.writeFile(path, bytes);
  if (!sameBytes(await fs.readFile(path), bytes)) throw new Error(`${path} did not read back as written.`);
  return path;
}

/** The ref a file writes for its copy at `path`. */
function newRef(file: string, path: string): string {
  if (file.endsWith(".canvas")) return `"vault:${encodeImagePath(path)}"`;
  const dir = parentOf(file);
  return `](${encodeImagePath(dir ? path.slice(dir.length + 1) : path)})`;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The pictures in `olds` some note or canvas still names, by file name (`<uuid>.<ext>`). Dot folders
 * (`.git`, `.weaveforge` with its trash and database) are never listed: a locked file there failed
 * the whole walk, and every old picture stayed.
 */
async function stillNamed(fs: IWorkspaceFs, olds: readonly string[]): Promise<Set<string>> {
  const named = new Set<string>();
  if (!olds.length) return named;
  const dirs = [""];
  while (dirs.length) {
    for (const entry of await fs.list(dirs.pop()!)) {
      if (nameOf(entry.path).startsWith(".")) continue;
      if (entry.kind === "dir") dirs.push(entry.path);
      else if (/\.(md|canvas)$/.test(entry.path)) {
        const text = await fs.readText(entry.path).catch(() => "");
        for (const old of olds) if (text.includes(nameOf(old))) named.add(old);
      }
    }
  }
  return named;
}

/**
 * Moves every old picture `files` show. Each file is rewritten only while it
 * still holds the text it was read with; one that cannot be is left for the
 * next run, and the pictures it names stay. An old picture goes to the trash
 * only when no note or canvas anywhere in the workspace still names it.
 * True when anything changed.
 */
export async function moveLegacyImages(fs: IWorkspaceFs, files: readonly LegacyImageFile[]): Promise<boolean> {
  if (!fs.writeTextIf) return false;
  let changed = false;
  const moved = new Set<string>();
  const kept = new Set<string>();
  for (const file of files) {
    const refs = refsOf(file);
    if (!refs.length) continue;
    const dir = noteImageDir(file.path);
    if (!dir) continue;
    const copies = new Map<string, string>();
    const olds = new Map<string, string>();
    let text = file.text;
    try {
      for (const ref of refs) {
        let copy = copies.get(ref.source);
        if (copy === undefined) {
          const old = await locate(fs, file.path, ref.source);
          if (!old) continue;
          copy = await copyInto(fs, dir, await fs.readFile(old), old.slice(old.lastIndexOf(".") + 1).toLowerCase());
          copies.set(ref.source, copy);
          olds.set(ref.source, old);
        }
        text = text.split(ref.whole).join(newRef(file.path, copy));
      }
      if (text === file.text) continue;
      if (!(await fs.writeTextIf(file.path, text, file.text))) throw new Error(`${file.path} changed on disk.`);
      if ((await fs.readText(file.path)) !== text) throw new Error(`${file.path} did not read back as written.`);
      changed = true;
      for (const old of olds.values()) moved.add(old);
    } catch {
      // Left as it was: its old pictures stay for the next run.
      for (const ref of refs) {
        const old = await locate(fs, file.path, ref.source).catch(() => null);
        if (old) kept.add(old);
      }
    }
  }
  const named = await stillNamed(fs, [...moved].filter((old) => !kept.has(old)));
  for (const old of moved) {
    if (kept.has(old) || named.has(old)) continue;
    // A paper picture's thumbnail goes with it.
    const thumb = FULL.test(old) ? old.replace(FULL, ".thumb.webp") : null;
    for (const target of [old, `${old}.sha256`, ...(thumb ? [thumb, `${thumb}.sha256`] : [])]) {
      if (await fs.stat(target)) await moveToTrash(fs, target, Date.now());
    }
  }
  return changed;
}

const ID_NAMED = new RegExp(`^${UUID}(?:\\.full)?\\.${EXT}$`, "i");
const BUCKETS = ["assets/notes", "assets/paper-images"];

/** Every file under `dir`, one list per folder. */
async function filesUnder(fs: IWorkspaceFs, dir: string): Promise<string[]> {
  const out: string[] = [];
  const dirs = [dir];
  while (dirs.length) {
    for (const entry of await fs.list(dirs.pop()!)) {
      if (entry.kind === "dir") dirs.push(entry.path);
      else out.push(entry.path);
    }
  }
  return out;
}

/** Removes `dir` and the folders under it that hold no file. */
async function pruneEmpty(fs: IWorkspaceFs, dir: string): Promise<void> {
  for (const entry of await fs.list(dir)) if (entry.kind === "dir") await pruneEmpty(fs, entry.path);
  if ((await fs.list(dir)).length === 0) await fs.remove(dir, { recursive: true });
}

/**
 * Trashes the old bucket pictures (`<uuid>.<ext>`, a paper's `<uuid>.full.<ext>`) that no note or
 * canvas outside dot folders names, with their hash files and thumbnails, then the emptied folders.
 * A picture a note still names stays. True when anything moved.
 */
export async function trashUnnamedLegacyImages(fs: IWorkspaceFs): Promise<boolean> {
  const projects = (await fs.list("")).filter((e) => e.kind === "dir" && !nameOf(e.path).startsWith(".")).map((e) => e.path);
  const buckets: string[] = [];
  for (const root of ["", ...projects]) {
    for (const bucket of BUCKETS) if ((await fs.stat(join(root, bucket)))?.kind === "dir") buckets.push(join(root, bucket));
  }
  if (!buckets.length) return false;
  const all = (await Promise.all(buckets.map((bucket) => filesUnder(fs, bucket)))).flat();
  const olds = all.filter((path) => ID_NAMED.test(nameOf(path)));
  const named = await stillNamed(fs, olds);
  const present = new Set(all);
  let moved = false;
  for (const old of olds) {
    if (named.has(old)) continue;
    const thumb = FULL.test(old) ? old.replace(FULL, ".thumb.webp") : null;
    for (const target of [old, `${old}.sha256`, ...(thumb ? [thumb, `${thumb}.sha256`] : [])]) {
      if (present.has(target)) await moveToTrash(fs, target, Date.now());
    }
    moved = true;
  }
  if (moved) for (const bucket of buckets) await pruneEmpty(fs, bucket).catch(() => undefined);
  return moved;
}
