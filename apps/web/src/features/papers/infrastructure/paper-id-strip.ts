import type { IWorkspaceFs } from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";
import { changeJsonRows, readJsonRows } from "@/lib/json-rows-file";
import { FileExperimentRepository } from "@/backend/providers/files/file-experiment-repo";
import { logToApp, type AppLogInput } from "@/lib/error-report/app-log";
import { rootOf, writeIfUnchanged, type RootLike } from "@/backend/providers/files/file-entity-store";
import type { SettingsSection } from "@/backend/providers/files/file-tag-repo";
import { readLegacyIdMap, recordLegacyIds, rememberLegacyIds } from "./paper-id-map";

/**
 * One-time pass (0.9.8, id strip phase 2b): a paper file stamped with `weaveforge-id`
 * (0.9.7 and older) becomes id-less, and is known by its path from then on.
 *
 * For each stamped paper, in this order, so the paper stays consistent at every step:
 * 1. its pins (`annotation-pins.json`) and its annotation sidecar records move to the path;
 * 2. its `citationAlerts` setting moves to the path;
 * 3. its frontmatter `weaveforge-id` line is dropped, last.
 * A crash between steps leaves that paper stamped and readable; the next open finishes it.
 *
 * Skipped, never changed: conflict copies (`conflictOf`), files that cannot be read, two
 * files with the same id, and ids the caller keeps (shared papers). The marker
 * `.weaveforge/paper-id-strip.json` is written only when every drop succeeded, so a run
 * with a failed drop is retried on the next open.
 */

/** Where the pass records that it finished. */
export function markerPath(root: RootLike): string {
  const base = rootOf(root);
  return `${base ? `${base}/.weaveforge` : ".weaveforge"}/paper-id-strip.json`;
}

const PINS_NAME = "annotation-pins.json";

export interface PaperIdStripOptions {
  fs: IWorkspaceFs;
  root: RootLike;
  settings: SettingsSection;
  /**
   * Whether the signed-in user has shared this stamped id; a shared paper keeps its id.
   * A throw (share state unknown) stops the whole pass before any change.
   */
  isShared: (id: string) => Promise<boolean>;
  /** Where findings go; silent by default. */
  report?: (entry: AppLogInput) => void;
  /** Told once per run, after the map is saved, which old ids became which paths (only when some did). */
  onStripped?: (moved: Record<string, string>) => void | Promise<void>;
  /** Told once per run that left papers behind (skipped or failed); never on a clean run. */
  onNotice?: (counts: { skipped: number; failed: number }) => void;
}

export interface PaperIdStripResult {
  status: "done" | "already-done" | "incomplete";
  /** Papers whose id was dropped by this run. */
  stripped: number;
  /** Files the pass left alone, and why it did not touch them. */
  skipped: string[];
}

interface StampedPaper {
  path: string;
  id: string;
  text: string;
}

/** Runs the pass unless its marker exists. Never throws for a single paper; see `incomplete`. */
export async function stripPaperIds(options: PaperIdStripOptions): Promise<PaperIdStripResult> {
  const { fs } = options;
  const root = rootOf(options.root);
  const report = options.report ?? (() => undefined);
  if (await fs.stat(markerPath(options.root))) return { status: "already-done", stripped: 0, skipped: [] };

  const { stamped, skipped } = await scanStamped(fs, root, options.isShared);
  let failed = 0;
  let stripped = 0;
  const moved: Record<string, string> = {};
  for (const paper of stamped) {
    try {
      const moves = artifactMoves(paper, root);
      const clash = await artifactClash(fs, moves);
      if (clash) {
        skipped.push(paper.path);
        report({ level: "warn", source: "papers", message: `Paper id kept: ${clash} already exists with other content.` });
        continue;
      }
      await rekeyPins(fs, root, paper.id, paper.path);
      await rekeyCitationAlert(options.settings, paper.id, paper.path);
      await rekeyAnnotations(fs, paper.id, paper.path);
      await copyArtifacts(fs, moves);
      await options.settings.flush?.();
      await dropId(fs, paper);
      stripped += 1;
      moved[paper.id] = paper.path;
      await removeOldArtifacts(fs, moves, report);
    } catch (error) {
      failed += 1;
      report({
        level: "warn",
        source: "papers",
        message: `Paper id not dropped yet: ${paper.path}`,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await options.settings.flush?.();
  if (stripped > 0) {
    await recordLegacyIds(fs, options.root, moved);
    await options.onStripped?.(moved);
  }
  if (skipped.length + failed > 0) options.onNotice?.({ skipped: skipped.length, failed });
  for (const path of skipped) {
    report({ level: "info", source: "papers", message: `Paper id strip skipped ${path}.` });
  }
  if (failed > 0) return { status: "incomplete", stripped, skipped };

  await writeMarker(fs, options.root, stripped);
  return { status: "done", stripped, skipped };
}

interface ArtifactMove {
  from: string;
  to: string;
}

/** The PDF and HTML cache files keyed by the stamped id, and where the path keys them. */
function artifactMoves(paper: StampedPaper, root: string): ArtifactMove[] {
  const core = typedCore();
  return [
    { from: core.paperPdfPath(paper.id, root), to: core.paperPdfPath(paper.path, root) },
    { from: core.paperHtmlPath(paper.id, root), to: core.paperHtmlPath(paper.path, root) },
  ];
}

/** The first target that already holds other bytes than its source; such a paper keeps its id. */
async function artifactClash(fs: IWorkspaceFs, moves: ArtifactMove[]): Promise<string | null> {
  for (const move of moves) {
    if (!(await fs.stat(move.from)) || !(await fs.stat(move.to))) continue;
    if (!sameBytes(await fs.readFile(move.from), await fs.readFile(move.to))) return move.to;
  }
  return null;
}

/** Copies each source to its target, unless the target already has it, and reads the copy back. */
async function copyArtifacts(fs: IWorkspaceFs, moves: ArtifactMove[]): Promise<void> {
  for (const move of moves) {
    if (!(await fs.stat(move.from))) continue;
    const bytes = await fs.readFile(move.from);
    if (!(await fs.stat(move.to))) await fs.writeFile(move.to, bytes);
    if (!sameBytes(bytes, await fs.readFile(move.to))) throw new Error(`${move.to}: copy does not match.`);
  }
}

/** Removes the old copies once the paper's id is gone; a failure here leaves a spare file, not a loss. */
async function removeOldArtifacts(
  fs: IWorkspaceFs,
  moves: ArtifactMove[],
  report: (entry: AppLogInput) => void,
): Promise<void> {
  for (const move of moves) {
    try {
      if (await fs.stat(move.from)) await fs.remove(move.from);
    } catch (error) {
      report({
        level: "warn",
        source: "papers",
        message: `Old paper file kept: ${move.from}`,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** The stamped papers the pass may change, and the files it leaves alone. */
async function scanStamped(
  fs: IWorkspaceFs,
  root: string,
  isShared: (id: string) => Promise<boolean>,
): Promise<{ stamped: StampedPaper[]; skipped: string[] }> {
  const core = typedCore();
  const dir = core.entityDir("paper", root);
  const skipped: string[] = [];
  const found: StampedPaper[] = [];
  if (!(await fs.stat(dir))) return { stamped: [], skipped };
  for await (const entry of fs.walk(dir)) {
    if (!entry.path.endsWith(".paper.md")) continue;
    let text: string;
    let row: Record<string, unknown>;
    try {
      text = await fs.readText(entry.path);
      row = core.paperRowFromFile(text) as Record<string, unknown>;
    } catch {
      skipped.push(entry.path);
      continue;
    }
    if (isConflictCopy(text)) {
      skipped.push(entry.path);
      continue;
    }
    if (typeof row.id !== "string" || !row.id) continue;
    if (await isShared(row.id)) continue;
    found.push({ path: entry.path, id: row.id, text });
  }
  const count = new Map<string, number>();
  for (const paper of found) count.set(paper.id, (count.get(paper.id) ?? 0) + 1);
  const stamped = found.filter((paper) => count.get(paper.id) === 1);
  for (const paper of found) if ((count.get(paper.id) ?? 0) > 1) skipped.push(paper.path);
  return { stamped, skipped };
}

/** Pin rows of `id` move to `path`; a row the path already has for the same key is dropped. */
async function rekeyPins(fs: IWorkspaceFs, root: string, id: string, path: string): Promise<void> {
  const file = `${root ? `${root}/.weaveforge` : ".weaveforge"}/${PINS_NAME}`;
  const { rows } = await readJsonRows(fs, file);
  if (!rows.some((row) => row.paperId === id)) return;
  await changeJsonRows(fs, file, (current) => {
    const kept = current.filter(
      (row) =>
        !(
          row.paperId === id &&
          current.some((other) => other.paperId === path && other.annotationKey === row.annotationKey)
        ),
    );
    return kept.map((row) => (row.paperId === id ? { ...row, paperId: path } : row));
  });
}

/** The `citationAlerts` entry of `id` moves to `path`, unless the path already has one. */
async function rekeyCitationAlert(settings: SettingsSection, id: string, path: string): Promise<void> {
  const map = settings.get(["citationAlerts"]);
  if (!map || typeof map !== "object" || !Object.prototype.hasOwnProperty.call(map, id)) return;
  const value = (map as Record<string, unknown>)[id];
  if ((map as Record<string, unknown>)[path] === undefined) await settings.set(["citationAlerts", path], value);
  await settings.set(["citationAlerts", id], undefined);
}

/** Experiments linked to `from` link to `to` now. */
async function rekeyExperiments(root: string, fs: IWorkspaceFs, from: string, to: string): Promise<void> {
  const experiments = new FileExperimentRepository(fs, () => root);
  for (const experiment of await experiments.list({ relatedPaper: from })) {
    await experiments.patch(experiment.id, { relatedPaper: to });
  }
}

/** Sidecar records that name `id` name `path` now. */
async function rekeyAnnotations(fs: IWorkspaceFs, id: string, path: string): Promise<void> {
  const core = typedCore();
  const sidecar = core.annotationsFilePath(path);
  if (!(await fs.stat(sidecar))) return;
  const text = await fs.readText(sidecar);
  const rows = core.parseAnnotationsFile(text) as unknown as { paperId?: string }[];
  if (!rows.some((row) => row.paperId === id)) return;
  const next = core.renderAnnotationsFile(
    rows.map((row) => (row.paperId === id ? { ...row, paperId: path } : row)) as never,
  );
  await writeIfUnchanged(fs, sidecar, next, text);
}

/** Removes the `weaveforge-id` line from the frontmatter, and checks the result still reads. */
async function dropId(fs: IWorkspaceFs, paper: StampedPaper): Promise<void> {
  const next = removeIdLine(paper.text);
  if (next === null) throw new Error(`${paper.path}: no id line to drop.`);
  const row = typedCore().paperRowFromFile(next) as Record<string, unknown>;
  if (row.id !== undefined && row.id !== "") throw new Error(`${paper.path}: id line not removed.`);
  await writeIfUnchanged(fs, paper.path, next, paper.text);
}

/** A conflict copy: its frontmatter names `conflictOf:` (the id line was renamed, see file-entity-store). */
function isConflictCopy(text: string): boolean {
  if (!text.startsWith("---")) return false;
  const close = text.indexOf("\n---", 3);
  return close >= 0 && /^conflictOf:/m.test(text.slice(0, close));
}

/** The text without its frontmatter `weaveforge-id:` line, or null when there is none. */
export function removeIdLine(text: string): string | null {
  if (!text.startsWith("---")) return null;
  const close = text.indexOf("\n---", 3);
  if (close < 0) return null;
  const head = text.slice(0, close + 1);
  const match = /^weaveforge-id:[^\r\n]*\r?\n/m.exec(head);
  if (!match) return null;
  return text.slice(0, match.index) + text.slice(match.index + match[0].length);
}

async function writeMarker(fs: IWorkspaceFs, root: RootLike, stripped: number): Promise<void> {
  const file = markerPath(root);
  await fs.mkdirp(file.slice(0, file.lastIndexOf("/")));
  await fs.writeFile(file, `${JSON.stringify({ version: 1, stripped, at: new Date().toISOString() })}\n`);
}

/** The hook a repository runs before its first read: the pass, with its findings in the app log. */
export function paperIdStripOnOpen(
  fs: IWorkspaceFs,
  root: RootLike,
  settings: SettingsSection,
  isShared: (id: string) => Promise<boolean>,
  onStripped?: PaperIdStripOptions["onStripped"],
  onNotice?: PaperIdStripOptions["onNotice"],
): () => Promise<void> {
  return async () => {
    try {
      await stripPaperIds({ fs, root, settings, isShared, report: logToApp, onStripped, onNotice });
      rememberLegacyIds(await readLegacyIdMap(fs, root));
    } catch (error) {
      logToApp({
        level: "warn",
        source: "papers",
        message: "Paper id strip did not run.",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };
}


/**
 * A folder rename moves the paper files, but an unstamped paper is keyed by its path: its pins,
 * citation alert, annotation rows and PDF/HTML cache still name the old path. Each `.paper.md`
 * under the new folder is rekeyed from its old path. A stamped paper is keyed by its uuid, so
 * none of its rows match the old path and none move.
 */
export async function rekeyMovedFolder(
  fs: IWorkspaceFs,
  settings: SettingsSection,
  from: string,
  to: string,
): Promise<void> {
  for await (const file of fs.walk(to)) {
    if (!file.path.endsWith(".paper.md")) continue;
    await rekeyPaperKey(fs, settings, to, from + file.path.slice(to.length), file.path);
  }
}

/**
 * A paper's key changed from `from` to `to` inside `root`: its pins, citation alert, annotation
 * rows, experiment links and PDF/HTML follow it. Used for a folder move (path to path) and for
 * a share stamp (path to uuid). A PDF or HTML clash at the new key keeps the artifacts where they are.
 */
export async function rekeyPaperKey(
  fs: IWorkspaceFs,
  settings: SettingsSection,
  root: string,
  from: string,
  to: string,
): Promise<void> {
  await rekeyPins(fs, root, from, to);
  await rekeyCitationAlert(settings, from, to);
  await rekeyAnnotations(fs, from, to);
  await rekeyExperiments(root, fs, from, to);
  const moves = artifactMoves({ id: from, path: to, text: "" }, root);
  if ((await artifactClash(fs, moves)) !== null) return;
  await copyArtifacts(fs, moves);
  await removeOldArtifacts(fs, moves, (entry) => logToApp(entry));
}
