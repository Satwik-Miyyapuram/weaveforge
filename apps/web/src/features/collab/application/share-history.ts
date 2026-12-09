/**
 * 0.9.12 files sharing: versions of a note's shared copy, kept by the owner in
 * the local folder (one file per version, by share key) so a bad edit to the
 * shared copy can be put back from the history list.
 */
import type { IWorkspaceFs } from "@weaveforge/core";

const DIR = ".weaveforge/local/share-history";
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
  ) {}

  /** Newest first. */
  async list(key: string): Promise<ShareVersion[]> {
    if (!(await this.fs.stat(dir(key)))) return [];
    const versions: ShareVersion[] = [];
    for (const entry of await this.fs.list(dir(key))) {
      const id = entry.path.slice(entry.path.lastIndexOf("/") + 1).replace(/\.md$/, "");
      const match = NAME.exec(`${id}.md`);
      if (entry.kind !== "file" || !match || !isReason(match[2]!)) continue;
      versions.push({ id, at: new Date(Number(match[1])), reason: match[2] });
    }
    return versions.sort((a, b) => (a.id < b.id ? 1 : -1));
  }

  async read(key: string, id: string): Promise<string | null> {
    if (!NAME.test(`${id}.md`)) return null;
    const path = `${dir(key)}/${id}.md`;
    return (await this.fs.stat(path)) ? this.fs.readText(path) : null;
  }

  /** Keeps `text` unless the newest version already says it; drops the oldest past the limit. */
  async keep(key: string, reason: VersionReason, text: string): Promise<void> {
    const versions = await this.list(key);
    if (versions[0] && (await this.read(key, versions[0].id)) === text) return;
    await this.fs.mkdirp(dir(key));
    await this.fs.writeFile(`${dir(key)}/${String(this.now()).padStart(13, "0")}-${reason}.md`, text);
    for (const old of versions.slice(this.limit - 1)) await this.fs.remove(`${dir(key)}/${old.id}.md`);
  }

  async drop(key: string): Promise<void> {
    if (await this.fs.stat(dir(key))) await this.fs.remove(dir(key), { recursive: true });
  }
}

function isReason(value: string): value is VersionReason {
  return (REASONS as readonly string[]).includes(value);
}

function dir(key: string): string {
  return `${DIR}/${localKey(key)}`;
}

/** A share key as a file name; a hand-edited legacy key could otherwise leave the folder. */
export function localKey(key: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`"${key}" is not a share key.`);
  return key;
}
