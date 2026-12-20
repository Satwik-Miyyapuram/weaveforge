import type { IWorkspaceFs } from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";
import { changeJsonRows, readJsonRows } from "@/lib/json-rows-file";
import { FileExperimentRepository } from "@/backend/providers/files/file-experiment-repo";
import { logToApp, type AppLogInput } from "@/lib/error-report/app-log";
import { rootOf, writeIfUnchanged, type RootLike } from "@/backend/providers/files/file-entity-store";
import { paperSlot, type ProjectSettings } from "@/backend/providers/files/project-settings";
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
  settings: ProjectSettings;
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
  // Pinned: a folder switch mid-pass cannot split its moves between two folders.
  const fs = (options.fs as { pin?: () => IWorkspaceFs }).pin?.() ?? options.fs;
  const root = rootOf(options.root);
  const report = options.report ?? (() => undefined);
  if (await fs.stat(markerPath(root))) return { status: "already-done", stripped: 0, skipped: [] };

  const finished = await finishDroppedIds(fs, root, options.settings, report);
  const moved: Record<string, string> = { ...finished.done };
  let failed = finished.failed;

  const { stamped, skipped } = await scanStamped(fs, root, options.isShared);
  let stripped = 0;
  for (const paper of stamped) {
    try {
      const clash = await moveKey(fs, options.settings, root, paper.id, paper.path, paper.path, report, async () => {
        // The map goes before the drop: a crash between the two leaves a still-stamped paper, which the next pass retries whole.
        await recordLegacyIds(fs, root, { [paper.id]: paper.path });
        try {
          await dropId(fs, paper);
        } catch (error) {
          // The paper still reads by its id: its rows go back under it until the next pass.
          await rekeyPaperRows(fs, options.settings, root, paper.path, paper.id, paper.path);
          throw error;
        }
      });
      if (clash !== null) {
        skipped.push(paper.path);
        report({ level: "warn", source: "papers", message: `Paper id kept: ${clash} already exists with other content.` });
        continue;
      }
      stripped += 1;
      moved[paper.id] = paper.path;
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
  if (Object.keys(moved).length > 0) await options.onStripped?.(moved);
  if (skipped.length + failed > 0) options.onNotice?.({ skipped: skipped.length, failed });
  for (const path of skipped) {
    report({ level: "info", source: "papers", message: `Paper id strip skipped ${path}.` });
  }
  if (failed > 0) return { status: "incomplete", stripped, skipped };

  await writeMarker(fs, root, stripped);
  return { status: "done", stripped, skipped };
}

/**
 * A run that stopped after a drop left that paper's rows under its old id. The id map names those
 * papers; one whose file has no id line now gets its rows and artifacts moved. A failure counts.
 */
async function finishDroppedIds(
  fs: IWorkspaceFs,
  root: string,
  settings: ProjectSettings,
  report: (entry: AppLogInput) => void,
): Promise<{ done: Record<string, string>; failed: number }> {
  const done: Record<string, string> = {};
  let failed = 0;
  for (const [id, path] of Object.entries(await readLegacyIdMap(fs, root))) {
    try {
      if (!(await fs.stat(path))) continue;
      if (removeIdLine(await fs.readText(path)) !== null) continue; // still stamped: the drop has not run
      await rekeyPaperKey(fs, settings, root, id, path, path);
      done[id] = path;
    } catch (error) {
      failed += 1;
      report({
        level: "warn",
        source: "papers",
        message: `Paper rows not moved yet: ${path}`,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { done, failed };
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

/**
 * The first PDF or HTML target that a share of `from` to `to` would clash with, or null. Read only:
 * the share checks this before it stamps, so a refused share leaves the paper and its files as they were.
 */
export function shareArtifactClash(fs: IWorkspaceFs, root: string, from: string, to: string): Promise<string | null> {
  return artifactClash(fs, artifactMoves({ id: from, path: to, text: "" }, root));
}

/**
 * Copies each source to its target, unless the target already has it, and reads the copy back.
 * A copy that does not read back as written returns its target: a concurrent writer owns that
 * file, so it is left as it is and the caller stops before moving anything.
 */
async function copyArtifacts(fs: IWorkspaceFs, moves: ArtifactMove[]): Promise<string | null> {
  for (const move of moves) {
    if (!(await fs.stat(move.from))) continue;
    const bytes = await fs.readFile(move.from);
    if (!(await fs.stat(move.to))) await fs.writeFile(move.to, bytes);
    if (!sameBytes(bytes, await fs.readFile(move.to))) return move.to;
  }
  return null;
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

/** Time of a pin row; a missing or unreadable time counts as the oldest. */
function pinTime(row: { createdAt?: unknown }): number {
  return Date.parse(String(row.createdAt ?? "")) || 0;
}

/**
 * Pin rows of `id` move to `path`. Where both name the same annotation key, the newer row wins;
 * a tie keeps the row already at the path.
 */
async function rekeyPins(fs: IWorkspaceFs, root: string, id: string, path: string): Promise<void> {
  const file = `${root ? `${root}/.weaveforge` : ".weaveforge"}/${PINS_NAME}`;
  const { rows } = await readJsonRows(fs, file);
  if (!rows.some((row) => row.paperId === id)) return;
  await changeJsonRows(fs, file, (current) =>
    current.flatMap((row) => {
      if (row.paperId === path) {
        const moving = current.find((other) => other.paperId === id && other.annotationKey === row.annotationKey);
        return moving && pinTime(moving) > pinTime(row) ? [] : [row];
      }
      if (row.paperId === id) {
        const existing = current.find((other) => other.paperId === path && other.annotationKey === row.annotationKey);
        if (existing && pinTime(row) <= pinTime(existing)) return [];
        return [{ ...row, paperId: path }];
      }
      return [row];
    }),
  );
}

/**
 * The citation alert of `from` moves to `to`, unless `to` already has one. Each key lives in its own project's
 * settings (a bare id in `root`'s): a project rename finds the old project gone and keeps the alert, whose key
 * is relative to the project, where it is.
 */
async function rekeyCitationAlert(settings: ProjectSettings, root: string, from: string, to: string): Promise<void> {
  const source = paperSlot(from, root);
  const target = paperSlot(to, root);
  const value = await settings.get(source.project, ["citationAlerts", source.key]);
  if (value === undefined) return;
  if ((await settings.get(target.project, ["citationAlerts", target.key])) === undefined) {
    await settings.set(target.project, ["citationAlerts", target.key], value);
  }
  await settings.set(source.project, ["citationAlerts", source.key], undefined);
}

/** Experiments linked to `from` link to `to` now. */
async function rekeyExperiments(root: string, fs: IWorkspaceFs, from: string, to: string): Promise<void> {
  const experiments = new FileExperimentRepository(fs, () => root);
  for (const experiment of await experiments.list({ relatedPaper: from })) {
    await experiments.patch(experiment.id, { relatedPaper: to });
  }
}

/** The annotation sidecar of the paper file at `filePath` (it never moves on a share): rows that name `from` name `to` now. */
async function rekeyAnnotations(fs: IWorkspaceFs, from: string, to: string, filePath: string): Promise<void> {
  const core = typedCore();
  const sidecar = core.annotationsFilePath(filePath);
  if (!(await fs.stat(sidecar))) return;
  const text = await fs.readText(sidecar);
  const rows = core.parseAnnotationsFile(text) as unknown as { paperId?: string }[];
  if (!rows.some((row) => row.paperId === from)) return;
  const next = core.renderAnnotationsFile(
    rows.map((row) => (row.paperId === from ? { ...row, paperId: to } : row)) as never,
  );
  await writeIfUnchanged(fs, sidecar, next, text);
}

/**
 * Removes the `weaveforge-id` line from the frontmatter, and checks the result still reads. A paper
 * edited since the scan is read again and tried once more, while it still holds the same id.
 */
async function dropId(fs: IWorkspaceFs, paper: StampedPaper): Promise<void> {
  try {
    await dropIdFrom(fs, paper.path, paper.text);
  } catch (error) {
    const current = await fs.readText(paper.path).catch(() => null);
    if (current === null || current === paper.text) throw error;
    const row = typedCore().paperRowFromFile(current) as Record<string, unknown>;
    if (row.id !== paper.id) throw error;
    await dropIdFrom(fs, paper.path, current);
  }
}

async function dropIdFrom(fs: IWorkspaceFs, path: string, text: string): Promise<void> {
  const next = removeIdLine(text);
  if (next === null) throw new Error(`${path}: no id line to drop.`);
  const row = typedCore().paperRowFromFile(next) as Record<string, unknown>;
  if (row.id !== undefined && row.id !== "") throw new Error(`${path}: id line not removed.`);
  await writeIfUnchanged(fs, path, next, text);
}

/** A conflict copy: its frontmatter names `conflictOf:` (the id line was renamed, see file-entity-store). */
export function isConflictCopy(text: string): boolean {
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
  settings: ProjectSettings,
  isShared: (id: string) => Promise<boolean>,
  onStripped?: PaperIdStripOptions["onStripped"],
  onNotice?: PaperIdStripOptions["onNotice"],
): () => Promise<void> {
  return async () => {
    // The root and the pinned handles are fixed here: a folder switch during the pass cannot split it.
    const at = rootOf(root);
    const pinnedFs = (fs as { pin?: () => IWorkspaceFs }).pin?.() ?? fs;
    try {
      await stripPaperIds({
        fs: pinnedFs,
        root: at,
        settings,
        isShared,
        report: logToApp,
        onStripped,
        onNotice,
      });
      rememberLegacyIds(await readLegacyIdMap(pinnedFs, at));
      // Loaded here, not at the top: one-off repairs stay out of every screen's first load.
      const { moveStrandedPaperFiles, trashCopiedIdFiles } = await import("./stranded-paper-files");
      // Papers moved between projects before their ids were dropped left their PDFs behind.
      await moveStrandedPaperFiles(pinnedFs, at, logToApp);
      // Id-named copies no map names, whose bytes a paper's own file already holds.
      await trashCopiedIdFiles(pinnedFs, logToApp);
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
  settings: ProjectSettings,
  from: string,
  to: string,
): Promise<void> {
  for await (const file of fs.walk(to)) {
    if (!file.path.endsWith(".paper.md")) continue;
    try {
      await rekeyPaperKey(fs, settings, to, from + file.path.slice(to.length), file.path, file.path);
    } catch (error) {
      // One paper's failure does not stop the other papers or the folder move.
      logToApp({
        level: "warn",
        source: "papers",
        message: `Paper keys not moved: ${file.path}`,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** The rows keyed by a paper's key: pins, citation alert, annotation rows and experiment links. */
export async function rekeyPaperRows(
  fs: IWorkspaceFs,
  settings: ProjectSettings,
  root: string,
  from: string,
  to: string,
  filePath: string,
): Promise<void> {
  await rekeyPins(fs, root, from, to);
  await rekeyCitationAlert(settings, root, from, to);
  await rekeyAnnotations(fs, from, to, filePath);
  await rekeyExperiments(root, fs, from, to);
}

/**
 * Moves a paper's rows and PDF/HTML from key `from` to key `to`; `filePath` is the paper's file.
 * Returns the clashing target when one already holds other bytes: then nothing moves. `afterRows`
 * runs once the rows have moved, before the old artifacts are removed.
 */
async function moveKey(
  fs: IWorkspaceFs,
  settings: ProjectSettings,
  root: string,
  from: string,
  to: string,
  filePath: string,
  report: (entry: AppLogInput) => void,
  afterRows?: () => Promise<void>,
): Promise<string | null> {
  const moves = artifactMoves({ id: from, path: to, text: "" }, root);
  const clash = (await artifactClash(fs, moves)) ?? (await copyArtifacts(fs, moves));
  if (clash !== null) return clash;
  await rekeyPaperRows(fs, settings, root, from, to, filePath);
  await afterRows?.();
  await removeOldArtifacts(fs, moves, report);
  return null;
}

/**
 * A paper's key changed from `from` to `to` inside `root`: its rows and PDF/HTML follow it. Used for
 * a folder move (path to path) and for a share stamp (path to uuid). `filePath` is the paper's file: it
 * defaults to `to`, the path after a move; a share passes its path. When the new key's PDF or HTML
 * already holds other bytes, the whole rekey is skipped and logged, so no row moves ahead of its file.
 */
export async function rekeyPaperKey(
  fs: IWorkspaceFs,
  settings: ProjectSettings,
  root: string,
  from: string,
  to: string,
  filePath = to,
): Promise<void> {
  const clash = await moveKey(fs, settings, root, from, to, filePath, (entry) => logToApp(entry));
  if (clash === null) return;
  logToApp({
    level: "warn",
    source: "papers",
    message: `Paper keys not moved: ${filePath} (${clash} already exists with other content).`,
  });
}
