import { INK_NOTE_TYPE } from "../ink/parts-2.js";
import { WorkspacePathError } from "../shared/errors.js";
import { rust, type VaultPageBase } from "../shared/rust.js";
import {
  DEFAULT_SYNC_BRANCH,
  type GitPullResult,
  type GitPushResult,
  type GitRemoteStatus,
  type IWorkspaceGitRemote,
} from "./parts-2.js";
import type { WorkspaceSnapshot } from "./parts-2.js";

// --- folder-layout ---
/** Types for folder-layout. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
export const WORKSPACE_META_DIR = ".weaveforge";

export type WorkspaceEntityType =
  | "vault_page"
  | "ink_page"
  | "paper"
  | "reading_list"
  | "report_section"
  | "experiment"
  | "milestone"
  | "log_entry";

/** Top-level directory per entity type. */
export const ENTITY_DIRS: Record<WorkspaceEntityType, string> = {
  vault_page: "notes",
  // An ink note is a note: it lives in the same tree, reads in the same pane and
  // resolves `[[links]]` against the same table. Only its body differs — the
  // strokes are beside it in `<name>.ink/`, never in the markdown (§4.6).
  ink_page: "notes",
  paper: "papers",
  reading_list: "reading-lists",
  report_section: "report",
  experiment: "experiments",
  milestone: "plan",
  log_entry: "logbook",
};

/**
 * The type, spelled into the filename (`methods--a1b2c3.note.md`) so it survives where the directory
 * falls away (tabs, search, recent files). A hint only: `weaveforge-id` frontmatter, then the directory, decide.
 */
export const KIND_SUFFIX: Record<WorkspaceEntityType, string> = {
  vault_page: "note",
  // `.ink.md`: the note is still markdown — the text layer is the body, and the
  // strokes are per-page binary chunks in the `<name>.ink/` folder beside it (§4.1).
  ink_page: "ink",
  paper: "paper",
  reading_list: "list",
  report_section: "report",
  experiment: "experiment",
  milestone: "milestone",
  log_entry: "log",
};

/**
 * Every project gets its own `slug--id6` folder and every entity path is inside one, so a mirror
 * run's "departures" are departures from this project only (two projects may share a name).
 */
/** The project a run is scoped to. Read from the container, never guessed. */
export interface WorkspaceProject {
  id: string;
  name: string;
}

export interface FolderNode {
  id: string;
  title: string;
  parentId?: string;
}

/** Assets live in one tree so a body's relative links resolve from anywhere. */
export const ASSET_DIR = "assets";

/** Where a paper's PDF is kept in the folder: `papers/pdf/<paperId>.pdf`. */
export const PAPER_PDF_DIR = "papers/pdf";

/** Where a paper's full-text web page is kept: `papers/html/<paperId>.html`. */
export const PAPER_HTML_DIR = "papers/html";

// --- deserialize-workspace ---
/**
 * Shapes of a folder import: parsed entities and the diff against what is stored.
 * Parsing and the diff (`parseWorkspaceFolder`, `diffWorkspace`) are Rust, reached
 * through `rust()`. The folder is untrusted input: ids are matched conservatively
 * there, and paths are validated by the caller before reaching here.
 */
export interface ParsedEntity {
  /** Absent when the file carries no `weaveforge-id` — a hand-created file. */
  id?: string;
  type: WorkspaceEntityType;
  title: string;
  body: string;
  path: string;
  fields: Record<string, string | number | boolean | string[]>;
}

// Every type has a directory, so the directory table lists them all. An ink
// note declares its type in frontmatter as well as in its `.ink.md` suffix;
// without the declaration the directory would win and a note with strokes would
// import as a plain note — see the precedence note below.
const KNOWN_TYPES = new Set<string>(Object.keys(ENTITY_DIRS));

/**
 * Infer the type from the directory when frontmatter omits it: the first segment naming an entity
 * type wins, so both `notes/idea.md` and `msc-thesis--8d7317/notes/idea.md` read.
 */
const DIR_TYPES: Record<string, WorkspaceEntityType> = Object.fromEntries(
  (Object.entries(ENTITY_DIRS) as [WorkspaceEntityType, string][])
    // `notes/` holds ink notes too, but a file there without a declaration is a note.
    .filter(([type]) => type !== INK_NOTE_TYPE)
    .map(([type, dir]) => [dir, type]),
);

export function parseWorkspaceFile(path: string, content: string): ParsedEntity | null {
  const segments = path.split("/");
  // `.weaveforge/` at the root, or beside a project's files: bookkeeping either
  // way, and never an entity.
  if (segments.includes(WORKSPACE_META_DIR) || !path.endsWith(".md")) return null;
  if (segments[segments.length - 1] === "README.md") return null;

  const { frontmatter, body } = rust().readFrontmatter(content);
  const declared = rust().frontmatterString(frontmatter, "weaveforge-type");
  const fromDir = DIR_TYPES[segments[0] ?? ""] ?? DIR_TYPES[segments[1] ?? ""];
  // Frontmatter, then the directory, then the filename suffix. The suffix is
  // last because a file dragged into another directory is what its directory
  // says it is, and it is present at all so a loose `ideas.note.md` still
  // imports as a note.
  const type =
    declared && KNOWN_TYPES.has(declared)
      ? (declared as WorkspaceEntityType)
      : (fromDir ?? (rust().parseKindSuffix(path) as WorkspaceEntityType | undefined));
  if (!type) return null;

  const fileName = path.split("/").pop() ?? path;
  const title =
    rust().frontmatterString(frontmatter, "title") ??
    // Fall back to the filename minus any id suffix, so a hand-created
    // `notes/My idea.md` imports with a sensible title.
    rust().stripKindSuffix(fileName).replace(/--[a-zA-Z0-9]{1,8}$/, "");

  const fields: ParsedEntity["fields"] = {};
  for (const [key, value] of Object.entries(frontmatter)) {
    if (key === "weaveforge-id" || key === "weaveforge-type" || key === "title") continue;
    fields[key] = value as ParsedEntity["fields"][string];
  }

  // An ink note is stored as a note whose body starts with the ink header (see
  // `ink-note.ts`), so the folder's `ink_page` comes back as a `vault_page` with
  // its frontmatter ink keys folded into that line. The importer then treats it
  // as the note it is, and the strokes stay in `<name>.ink/` where they were.
  if (type === INK_NOTE_TYPE) {
    return {
      id: rust().frontmatterString(frontmatter, "weaveforge-id"),
      type: "vault_page",
      title: title.trim() || "Untitled",
      body: rust().writeInkNoteBody(rust().readInkNoteMeta(frontmatter), body.trimStart()),
      path,
      fields,
    };
  }

  return {
    id: rust().frontmatterString(frontmatter, "weaveforge-id"),
    type,
    title: title.trim() || "Untitled",
    body: body.trimStart(),
    path,
    fields,
  };
}

/**
 * What an import would do to one thing. `removed` comes only from the JSON data files: a relation,
 * tag or membership the folder stopped listing is a row the reader deleted.
 */
export type ImportAction = "created" | "updated" | "unchanged" | "conflict" | "removed";

/**
 * Which side changed since the mirror last wrote (the base): folder, workspace, or both (a conflict,
 * asked about rather than resolved). Each mirror run records a digest of every file it wrote.
 * The digest is FNV-1a on purpose: only compared against this app's own output, never authenticates,
 * and a collision costs a missed change rather than a forged one.
 */
export type ChangeSide = "neither" | "folder" | "workspace" | "both" | "unknown";

/**
 * Why an entry conflicts. `both-changed` may be settled either way; `type-mismatch` can only import
 * as a new note (the id names another kind); `broken-map` blocks the import until the canvas map is fixed.
 */
export type ConflictKind = "both-changed" | "type-mismatch" | "markers" | "broken-map";

export interface ImportDiffEntry {
  action: ImportAction;
  entity: ParsedEntity;
  /** Why an entry is a conflict, shown to the user before any write. */
  reason?: string;
  kind?: ConflictKind;
  /**
   * The fields a per-field merge could not settle, when one was attempted.
   *
   * Present only on a `both-changed` conflict that survived the merge, and it
   * names what is actually in dispute -- `body`, or a frontmatter key -- so the
   * user is asked about the disagreement rather than about the file.
   */
  conflictFields?: readonly string[];
  /**
   * Everything the resolver needs to offer a choice, when one was prepared.
   *
   * Filled by the folder import, not here: this module compares copies and has
   * no merge of its own. Present only on a `both-changed` conflict that the
   * per-field merge could not settle.
   */
  merge?: ImportMergeDetail;
}

/**
 * One key both sides moved, with all three sides so a person can pick.
 *
 * `ours` is the workspace's value and `theirs` the folder's, matching the
 * direction the rest of the import defaults in: an unsettled difference keeps
 * what is already in the app.
 */
export interface MergeFieldDispute {
  field: string;
  base: unknown;
  ours: unknown;
  theirs: unknown;
}

/**
 * What the resolver has for one conflicted file. `fields` and `body` are the merged result (one-sided
 * changes applied); `bodySides` holds both copies when the body is disputed, since the manifest keeps
 * only a digest of the base.
 */
export interface ImportMergeDetail {
  fields: Record<string, unknown>;
  body: string;
  disputed: readonly MergeFieldDispute[];
  bodySides?: { ours: string; theirs: string };
}

export interface ImportDiff {
  entries: ImportDiffEntry[];
  counts: Record<ImportAction, number>;
}

export interface ExistingEntity {
  id: string;
  type: WorkspaceEntityType;
  title: string;
  body: string;
  /** The folder path the workspace writes this entity to; an id-less file is matched by it. */
  path?: string;
}

// --- fs-port ---
/**
 * Filesystem port for the workspace folder. Deliberately small (no symlinks, modes, streams, watching)
 * so OPFS, File System Access, tests and the desktop can all satisfy it.
 * Paths are POSIX and relative to a root the adapter owns; adapters reject anything escaping it.
 */
export interface WorkspaceStat {
  path: string;
  size: number;
  modifiedAt: string;
  kind: "file" | "dir";
}

export interface IWorkspaceFs {
  readFile(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  /**
   * Write text only while the file still says `expected` (null = still missing).
   * False = somebody changed it since the caller read it, and nothing was written.
   * Optional: an adapter without it gets the caller's plain write.
   */
  writeTextIf?(path: string, text: string, expected: string | null): Promise<boolean>;
  remove(path: string, options?: { recursive?: boolean }): Promise<void>;
  mkdirp(path: string): Promise<void>;
  /** One level. */
  list(dir: string): Promise<readonly WorkspaceStat[]>;
  /** Recursive, files only. */
  walk(dir: string): AsyncIterable<WorkspaceStat>;
  stat(path: string): Promise<WorkspaceStat | null>;
  rename(from: string, to: string): Promise<void>;
  /**
   * Move a file only while nothing is at `to`. False = something is, and
   * nothing moved. Optional: without it, `renameIfAbsent` checks first.
   */
  renameNew?(from: string, to: string): Promise<boolean>;
}

/** Moves `from` to `to` unless something is already at `to`; false = nothing moved. */
export async function renameIfAbsent(fs: IWorkspaceFs, from: string, to: string): Promise<boolean> {
  if (fs.renameNew) return fs.renameNew(from, to);
  if (await fs.stat(to)) return false;
  await fs.rename(from, to);
  return true;
}

/**
 * Every file under `dir`, depth-first in `list` order: the `walk` an adapter
 * gets for free from its own one-level `list`. Sibling directories are listed
 * together, so a desktop walk costs one shell round trip per level, not per folder.
 */
export async function* walkByList(
  fs: Pick<IWorkspaceFs, "list">,
  dir: string,
  listed: Promise<readonly WorkspaceStat[]> = fs.list(dir),
): AsyncIterable<WorkspaceStat> {
  const entries = await listed;
  const subLists = new Map<string, Promise<readonly WorkspaceStat[]>>();
  for (const entry of entries) {
    if (entry.kind !== "dir") continue;
    const list = fs.list(entry.path);
    // A walk stopped early never awaits these; its failure is reported where it is awaited.
    list.catch(() => {});
    subLists.set(entry.path, list);
  }
  for (const entry of entries) {
    if (entry.kind === "file") yield entry;
    else yield* walkByList(fs, entry.path, subLists.get(entry.path));
  }
}

/**
 * Normalize a path and refuse anything that leaves the root (Rust check). Backslashes are folded first,
 * so a Windows zip cannot smuggle `..\..\etc`. Throws `WorkspacePathError`.
 */
export function safeWorkspacePath(path: string): string {
  try {
    return rust().safeWorkspacePath(path);
  } catch {
    throw new WorkspacePathError(path);
  }
}

/** True when a path is safe; for filtering archive entries without throwing. */
export function isSafeWorkspacePath(path: string): boolean {
  try {
    return rust().isSafeWorkspacePath(path);
  } catch {
    return false;
  }
}

// --- folder-mirror ---
/**
 * Keeping the folder in step with the database. One-way and best-effort: a mirror failure must never
 * fail the save that triggered it (a stale file is cheaper than a lost edit).
 */
export interface MirrorResult {
  written: string[];
  removed: string[];
  /** Unchanged files, skipped without a write. */
  unchanged: number;
  /**
   * A digest of every markdown file the folder now holds, by path.
   *
   * This is what the two sides agreed on at the end of this run, and the next
   * import compares against it to tell a folder edit from a workspace one.
   * Written and unchanged files alike: an unchanged file is still agreed.
   */
  mirrored: Record<string, string>;
  /**
   * Paths left as the folder has them because they changed since the mirror wrote them: overwriting
   * would lose a reader's edit before the import could offer it.
   */
  heldBack: string[];
  /**
   * The frontmatter and body digest of every note the folder now holds, so the next import can merge
   * per field. Notes only.
   */
  bases: Record<string, VaultPageBase>;
}

/**
 * Write a snapshot to the folder, removing files that no longer belong. Unchanged content is not
 * rewritten (serialization is deterministic), so git sees no churn.
 * Only files the serializer owns are removed; a user's own files and `.obsidian/` are left alone.
 */
export async function mirrorWorkspace(
  snapshot: WorkspaceSnapshot,
  fs: IWorkspaceFs,
  options: {
    /**
     * The project this snapshot belongs to. Every path is written inside its
     * folder, so a run for one project cannot mistake another project's files
     * for its own departed ones.
     */
    project: WorkspaceProject;
    /** Paths written by the previous run, so departures can be detected. */
    previousPaths?: readonly string[];
    /**
     * The digest of each path the last run wrote, from the project's manifest. A file that moved on
     * since the app wrote it is somebody's edit, and is left alone.
     */
    base?: Readonly<Record<string, string>>;
    /** Fetch a blob for an asset the folder references. */
    fetchAsset?(storagePath: string): Promise<Uint8Array | null>;
  },
): Promise<MirrorResult> {
  const { files, assets } = rust().serializeWorkspace(snapshot, options.project);
  const written: string[] = [];
  const removed: string[] = [];
  const heldBack: string[] = [];
  const held = new Set<string>();
  const mirrored: Record<string, string> = {};
  const bases: Record<string, VaultPageBase> = {};
  let unchanged = 0;

  /**
   * The file on disk, when it is a reader's edit rather than the app's content.
   * `known` is the text already read for this path, so it is not read twice.
   */
  const editedSinceBase = async (path: string, content: string, known?: string): Promise<boolean> => {
    const recorded = options.base?.[path];
    if (recorded === undefined) return false;
    const onDisk = known ?? (await fs.readText(path).catch(() => null));
    if (onDisk === null || onDisk === content) return false;
    return rust().digestText(onDisk) !== recorded;
  };

  const hold = (path: string) => {
    if (held.has(path)) return;
    held.add(path);
    heldBack.push(path);
    // Keep the prior agreed digest so a later run still sees the reader's unimported edit.
    const prior = options.base?.[path];
    if (prior !== undefined) mirrored[path] = prior;
  };

  for (const [path, content] of Object.entries(files)) {
    // One read answers "is it there" and "what does it say"; null is missing.
    const current = await fs.readText(path).catch(() => null);
    if (current !== null) {
      if (current === content || rust().unstampForCompare(path, current) === rust().unstampForCompare(path, content)) {
        mirrored[path] = rust().digestText(current);
        const noteBase = rust().vaultPageBase(path, current);
        if (noteBase) bases[path] = noteBase;
        unchanged += 1;
        continue;
      }
      // The folder's copy differs from what the app would write. If the app
      // wrote this path before and the file has moved on since, that difference
      // is the reader's edit: leave it, and say so.
      // The root README is shared by every project's mirror, so it never matches one project's base.
      if (!rust().isAppOwnedPath(path) && (await editedSinceBase(path, content, current))) {
        hold(path);
        continue;
      }
    }
    // Root-level files (README.md) have no directory to create, and "." is not
    // a valid workspace path.
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir) await fs.mkdirp(dir);
    // Checked against what was read above: an edit that landed since is kept and held.
    if (fs.writeTextIf) {
      if (!(await fs.writeTextIf(path, content, current))) {
        hold(path);
        continue;
      }
    } else {
      await fs.writeFile(path, content);
    }
    mirrored[path] = rust().digestText(content);
    const noteBase = rust().vaultPageBase(path, content);
    if (noteBase) bases[path] = noteBase;
    written.push(path);
  }

  if (options.fetchAsset) {
    for (const asset of assets) {
      // Assets are immutable once written: the storage path contains a uuid, so
      // a differing path means a different file. Re-fetching an existing one
      // would be a download for no reason.
      if (await fs.stat(asset.folderPath).catch(() => null)) {
        unchanged += 1;
        continue;
      }
      const bytes = await options.fetchAsset(asset.storagePath);
      if (!bytes) continue;
      const assetDir = asset.folderPath.split("/").slice(0, -1).join("/");
      if (assetDir) await fs.mkdirp(assetDir);
      await fs.writeFile(asset.folderPath, bytes);
      written.push(asset.folderPath);
    }
  }

  const current = new Set([...Object.keys(files), ...assets.map((a) => a.folderPath)]);
  for (const path of options.previousPaths ?? []) {
    if (current.has(path)) continue;
    // An entity the workspace no longer has, but whose file the reader has since
    // edited: the file is theirs now, and deleting it would be the mirror doing
    // to a deletion what it must not do to a write.
    if (await editedSinceBase(path, "")) {
      hold(path);
      continue;
    }
    const ok = await fs.remove(path).then(
      () => true,
      () => false,
    );
    if (ok) removed.push(path);
  }

  return { written, removed, unchanged, heldBack, mirrored, bases };
}

// --- git-port ---
/**
 * Git operations for the workspace folder: local history only, not a full git UI. Remotes are
 * `IWorkspaceGitRemote` in `git-remote.ts`, so local history never implies a server.
 */
export interface WorkspaceCommit {
  oid: string;
  message: string;
  authoredAt: string;
  author: string;
}

export interface GitFileStatus {
  path: string;
  state: "added" | "modified" | "deleted";
}

export interface GitAuthor {
  name: string;
  email: string;
}

export interface IWorkspaceGit {
  /** Which backend is in play, so the UI can say what history is available. */
  readonly kind: "none" | "isomorphic" | "native";
  isRepo(): Promise<boolean>;
  init(): Promise<void>;
  status(): Promise<readonly GitFileStatus[]>;
  /** Returns null when there was nothing to commit. */
  commitAll(message: string, author: GitAuthor): Promise<WorkspaceCommit | null>;
  log(options?: { path?: string; limit?: number }): Promise<readonly WorkspaceCommit[]>;
  /** File contents at a commit, or null when absent there. */
  readAt(oid: string, path: string): Promise<Uint8Array | null>;
}

/**
 * The default. Versioning is opt-in, and everything above it — mirroring,
 * export, import — has to work with git switched off, so "no git" is a real
 * implementation rather than a null check at every call site.
 */
export class NoOpWorkspaceGit implements IWorkspaceGit, IWorkspaceGitRemote {
  readonly kind = "none" as const;

  async isRepo(): Promise<boolean> {
    return false;
  }

  async init(): Promise<void> {
    /* nothing to initialise */
  }

  async status(): Promise<readonly GitFileStatus[]> {
    return [];
  }

  async commitAll(): Promise<WorkspaceCommit | null> {
    return null;
  }

  async log(): Promise<readonly WorkspaceCommit[]> {
    return [];
  }

  async readAt(): Promise<Uint8Array | null> {
    return null;
  }

  async remoteStatus(): Promise<GitRemoteStatus> {
    return { url: null, branch: DEFAULT_SYNC_BRANCH, ahead: 0, behind: 0 };
  }

  async connect(): Promise<GitRemoteStatus> {
    throw new Error(NO_HISTORY);
  }

  async pull(): Promise<GitPullResult> {
    throw new Error(NO_HISTORY);
  }

  async push(): Promise<GitPushResult> {
    throw new Error(NO_HISTORY);
  }
}

const NO_HISTORY = "Syncing with a remote needs folder history switched on.";
