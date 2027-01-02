/**
 * Turns a `[[link]]` in a file into the paper or note it names, and back (0.9.7 L3).
 * Files name each other by link, never by id; the app still asks by id.
 *
 * A paper is a `.paper.md` under the papers folder (id from its frontmatter, or its
 * path when it has none); a note is a `.note.md` under the notes folder with a
 * `weaveforge-id`. Each one's link is `[[file name minus .md]]`, or its workspace path
 * minus `.md` when another paper or note has the same name. Links match the way the
 * vault resolves them (`listItemKey`: case, alias and `.md` ignored); a link with a
 * folder (`[[papers/x.paper]]`) matches the file whose path ends with it. A link that
 * fits more than one file resolves to nothing rather than to a guess.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import type { ProjectRoot } from "./file-entity-store";

export type LinkTarget = { paperId: string } | { vaultPageId: string };

interface Entry {
  target: LinkTarget;
  /** The `listItemKey` of the file's bare link. */
  key: string;
  /** The `listItemKey` of the file's workspace path link. */
  pathKey: string;
  /** The file's workspace path minus `.md`. */
  path: string;
}

function idOf(target: LinkTarget): string {
  return "paperId" in target ? target.paperId : target.vaultPageId;
}

function sameTarget(a: LinkTarget, b: LinkTarget): boolean {
  return "paperId" in a === "paperId" in b && idOf(a) === idOf(b);
}

/** A file the scan could not read, and why. */
export interface Unreadable {
  path: string;
  reason: string;
}

/** Max concurrent file reads during a folder scan. */
const SCAN_READ_CONCURRENCY = 32;

function targetKey(target: LinkTarget): string {
  return `${"paperId" in target ? "p" : "v"}:${idOf(target)}`;
}

/** One scan of the folders; every lookup on it is free. */
export class Links {
  private readonly byId = new Map<string, Entry>();
  private readonly byKeyCount = new Map<string, number>();
  private readonly byPathKey = new Map<string, Entry[]>();
  private readonly bySuffix = new Map<string, Entry[]>();

  constructor(
    private readonly entries: readonly Entry[],
    /** Files the scan could not read. Their links and memberships are missing from this snapshot. */
    readonly unreadable: readonly Unreadable[] = [],
  ) {
    for (const entry of entries) {
      const idKey = targetKey(entry.target);
      if (!this.byId.has(idKey)) this.byId.set(idKey, entry);
      this.byKeyCount.set(entry.key, (this.byKeyCount.get(entry.key) ?? 0) + 1);
      const exact = this.byPathKey.get(entry.pathKey);
      if (exact) exact.push(entry);
      else this.byPathKey.set(entry.pathKey, [entry]);
      let pos = 0;
      for (;;) {
        const suffix = pos === 0 ? entry.pathKey : entry.pathKey.slice(pos);
        const list = this.bySuffix.get(suffix);
        if (list) list.push(entry);
        else this.bySuffix.set(suffix, [entry]);
        const slash = entry.pathKey.indexOf("/", pos);
        if (slash === -1) break;
        pos = slash + 1;
      }
    }
  }

  /** The paper or note `link` points at, or null when none or several do. */
  resolve(link: string): LinkTarget | null {
    const core = readyCore();
    const key = core.listItemKey(link);
    if (key === undefined) return null;
    const matches = (pathKey: string) =>
      pathKey === key || pathKey.endsWith(`/${key}`) || key.endsWith(`/${pathKey}`);
    // An unreadable file that could match means the link may name it: no guess among the readable ones.
    const hidden = this.unreadable.some((u) => {
      const pathKey = core.listItemKey(`[[${u.path.replace(/\.md$/, "")}]]`);
      return pathKey !== undefined && matches(pathKey);
    });
    if (hidden) return null;
    let found: Entry | undefined;
    const suffixHits = this.bySuffix.get(key);
    if (suffixHits) {
      if (suffixHits.length > 1) return null;
      found = suffixHits[0];
    }
    let slash = key.indexOf("/");
    while (slash !== -1) {
      const shorter = this.byPathKey.get(key.slice(slash + 1));
      if (shorter) {
        if (found || shorter.length > 1) return null;
        found = shorter[0];
      }
      slash = key.indexOf("/", slash + 1);
    }
    return found ? found.target : null;
  }

  /** Every paper and note, with its workspace path (`.md` included). */
  all(): { target: LinkTarget; path: string }[] {
    return this.entries.map((e) => ({ target: e.target, path: `${e.path}.md` }));
  }

  /** The workspace path (`.md` included) of the paper or note, or null when it has no file. */
  pathFor(target: LinkTarget): string | null {
    const hit = this.find(target);
    return hit ? `${hit.path}.md` : null;
  }

  /** The link to the paper or note, or null when it has no file. */
  linkFor(target: LinkTarget): string | null {
    const hit = this.find(target);
    if (!hit) return null;
    // An unreadable file with the same name makes the bare link ambiguous to resolve(): write the folder link.
    const core = readyCore();
    const shared =
      (this.byKeyCount.get(hit.key) ?? 0) > 1 ||
      this.unreadable.some((u) => core.listItemKey(`[[${u.path.slice(u.path.lastIndexOf("/") + 1).replace(/\.md$/, "")}]]`) === hit.key);
    const link = `[[${shared ? hit.path : hit.path.slice(hit.path.lastIndexOf("/") + 1)}]]`;
    // Never write a link that would not read back to this target (an unreadable file can hide even the folder link).
    const back = this.resolve(link);
    return back && sameTarget(back, hit.target) ? link : null;
  }

  private find(target: LinkTarget): Entry | undefined {
    return this.byId.get(targetKey(target));
  }
}

export class LinkIndex {
  /** The unreadable files (path and reason) already logged; see `snapshot`. */
  private warned = new Set<string>();

  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly root: ProjectRoot,
  ) {}

  /** Scans the folders once; use it for several lookups in one call. */
  async snapshot(): Promise<Links> {
    // Both folders at once: scanning papers first held the notes walk behind every paper read.
    const [paper, vault] = await Promise.all([this.scan("paper", [".paper.md"]), this.scan("vault_page", [".note.md", ".ink.md"])]);
    const unreadable = [...paper.unreadable, ...vault.unreadable];
    // Lookups keep the files they could read; each unreadable one is logged, never dropped silently.
    // Logged once while it stays unreadable for the same reason, so repeated lookups do not repeat it.
    // Two snapshots running at once may both log it; that only repeats a warning.
    const now = new Set(unreadable.map((u) => `${u.path}\0${u.reason}`));
    for (const u of unreadable) {
      if (!this.warned.has(`${u.path}\0${u.reason}`)) console.warn(`Skipped ${u.path}: could not read it.`, u.reason);
    }
    this.warned = now;
    // A legacy `.ink.md` sharing an id with a `.note.md` is the same note: the `.note.md` holds it.
    const held = new Set(vault.entries.filter((e) => !e.path.endsWith(".ink")).map((e) => idOf(e.target)));
    const notes = vault.entries.filter((e) => !e.path.endsWith(".ink") || !held.has(idOf(e.target)));
    return new Links([...paper.entries, ...notes], unreadable);
  }

  /** One lookup; see `Links.resolve`. */
  async resolve(link: string): Promise<LinkTarget | null> {
    return (await this.snapshot()).resolve(link);
  }

  /** One lookup; see `Links.linkFor`. */
  async linkFor(target: LinkTarget): Promise<string | null> {
    return (await this.snapshot()).linkFor(target);
  }

  private async scan(
    kind: "paper" | "vault_page",
    suffixes: readonly string[],
  ): Promise<{ entries: Entry[]; unreadable: Unreadable[] }> {
    const core = readyCore();
    const dir = core.entityDir(kind, this.root());
    const out: Entry[] = [];
    const unreadable: Unreadable[] = [];
    if (!(await this.fs.stat(dir))) return { entries: out, unreadable };
    const files: { path: string }[] = [];
    for await (const entry of this.fs.walk(dir)) if (entry.kind === "file" && suffixes.some((s) => entry.path.endsWith(s))) files.push(entry);
    // Read in bounded batches: avoids serial IPC stalls without flooding the host.
    const reads: PromiseSettledResult<string>[] = [];
    for (let i = 0; i < files.length; i += SCAN_READ_CONCURRENCY) {
      const batch = files.slice(i, i + SCAN_READ_CONCURRENCY);
      reads.push(...(await Promise.allSettled(batch.map((entry) => this.fs.readText(entry.path)))));
    }
    for (const [i, entry] of files.entries()) {
      const read = reads[i]!;
      let id: string | undefined;
      if (read.status === "rejected") {
        const error: unknown = read.reason;
        unreadable.push({ path: entry.path, reason: error instanceof Error ? error.message : String(error) });
        continue;
      }
      const text = read.value;
      try {
        if (kind === "paper") {
          const raw: unknown = core.paperRowFromFile(text).id;
          id = typeof raw === "string" && raw ? raw : entry.path;
        } else {
          // A note without an id is still a link target; its path is its id, as for papers.
          id = core.frontmatterString(core.readFrontmatter(text).frontmatter, "weaveforge-id") || entry.path;
        }
      } catch (error) {
        // A file whose frontmatter cannot be parsed may still be a member or a link target: report it.
        unreadable.push({ path: entry.path, reason: error instanceof Error ? error.message : String(error) });
        continue;
      }
      if (!id) continue;
      const path = entry.path.slice(0, -".md".length);
      const key = core.listItemKey(`[[${path.slice(path.lastIndexOf("/") + 1)}]]`);
      const pathKey = core.listItemKey(`[[${path}]]`);
      if (key === undefined || pathKey === undefined) continue;
      out.push({ target: kind === "paper" ? { paperId: id } : { vaultPageId: id }, key, pathKey, path });
    }
    return { entries: out, unreadable };
  }
}
