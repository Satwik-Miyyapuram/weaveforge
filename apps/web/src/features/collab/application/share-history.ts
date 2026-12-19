/**
 * 0.9.12 files sharing: versions of a note's shared copy, kept by the owner in
 * the local folder (one file per version, by share key) so a bad edit to the
 * shared copy can be put back from the history list. 0.9.15: in the note's project's
 * local folder, so the history goes with the project.
 */
import type { IWorkspaceFs } from "@weaveforge/core";

export const DIR = ".weaveforge/local/share-history";
const KEEP = 50;
const REASONS = ["shared", "opened", "bring-in", "restore"] as const;

export type VersionReason = (typeof REASONS)[number];
export type ShareVersion = { id: string; at: Date; reason: VersionReason };

// `<13-digit ms>-<reason>.md`: sorts by time as text.
const NAME = /^(\d{13})-([a-z-]+)\.md$/;

export class ShareHistory {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly now: () => number = Date.now,
    private readonly limit: number = KEEP,
    /** The project the item is in; "" is the workspace's own local folder. */
    private readonly project: () => Promise<string> = async () => "",
  ) {}

  /** Newest first. */
  async list(key: string): Promise<ShareVersion[]> {
    const at = await this.dir(key);
    if (!(await this.fs.stat(at))) return [];
    const versions: ShareVersion[] = [];
    for (const entry of await this.fs.list(at)) {
      const id = entry.path.slice(entry.path.lastIndexOf("/") + 1).replace(/\.md$/, "");
      const match = NAME.exec(`${id}.md`);
      if (entry.kind !== "file" || !match || !isReason(match[2]!)) continue;
      versions.push({ id, at: new Date(Number(match[1])), reason: match[2] });
    }
    return versions.sort((a, b) => (a.id < b.id ? 1 : -1));
  }

  async read(key: string, id: string): Promise<string | null> {
    if (!NAME.test(`${id}.md`)) return null;
    const path = `${await this.dir(key)}/${id}.md`;
    return (await this.fs.stat(path)) ? this.fs.readText(path) : null;
  }

  /** Keeps `text` unless the newest version already says it; drops the oldest past the limit. */
  async keep(key: string, reason: VersionReason, text: string): Promise<void> {
    const versions = await this.list(key);
    if (versions[0] && (await this.read(key, versions[0].id)) === text) return;
    const at = await this.dir(key);
    await this.fs.mkdirp(at);
    await this.fs.writeFile(`${at}/${String(this.now()).padStart(13, "0")}-${reason}.md`, text);
    for (const old of versions.slice(this.limit - 1)) await this.fs.remove(`${at}/${old.id}.md`);
  }

  async drop(key: string): Promise<void> {
    const at = await this.dir(key);
    if (await this.fs.stat(at)) await this.fs.remove(at, { recursive: true });
  }

  private async dir(key: string): Promise<string> {
    return localPath(await this.project(), `${DIR}/${localKey(key)}`);
  }
}

function isReason(value: string): value is VersionReason {
  return (REASONS as readonly string[]).includes(value);
}

/** `path` (a workspace `.weaveforge/local/...` path) inside `project`; "" keeps it at the workspace. */
export function localPath(project: string, path: string): string {
  return project ? `${project}/${path}` : path;
}

/** A share key as a file name; a hand-edited legacy key could otherwise leave the folder. */
export function localKey(key: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`"${key}" is not a share key.`);
  return key;
}
