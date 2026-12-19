/**
 * A paper's relay share key (0.9.12): the relay id of its summary's shared copy.
 * Kept in its project's local map `<project>/.weaveforge/local/paper-share-keys.json`
 * (0.9.15) under the paper's id (an id-less paper is stamped first), so the paper file is not
 * written for the key and a rename or move keeps the share.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey, newShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import { PAPER_KEY, type NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import type { PaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";
import { changeJsonRows, readJsonRows } from "@/lib/json-rows-file";
import type { RootLike } from "./file-entity-store";
import { localMapOf, PAPER_SHARE_KEYS } from "./project-local-maps";
import { activeOrNone, paperIdOf, paperSlot } from "./project-settings";

export class FilePaperShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly papers: PaperShareKeys,
    private readonly active: RootLike,
    private readonly random: () => string = newShareKey,
    /** Awaited first: moves the 0.9.14 workspace map into the project maps. */
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async find(ref: string): Promise<string | null> {
    await this.ready();
    return this.mapped(await this.papers.shareKeyOf(ref));
  }

  async ensure(ref: string): Promise<string> {
    await this.ready();
    const paperId = await this.papers.shareKey(ref);
    const { map, key: id } = this.slot(paperId);
    if (!map) throw new Error("Open a project to share this paper.");
    const existing = await this.mapped(paperId);
    // A key from before the prefix reads as a note on the recipient's side, so it is
    // replaced; the caller moves the old key's grants (`find` gave it the old key).
    if (existing?.startsWith(PAPER_KEY)) return existing;
    const key = `${PAPER_KEY}${this.random()}`;
    await changeJsonRows(this.fs, map, (rows) => [...rows.filter((r) => r.paperId !== id), { paperId: id, shareKey: key }]);
    return key;
  }

  async clear(ref: string): Promise<void> {
    await this.ready();
    const paperId = await this.papers.shareKeyOf(ref);
    if ((await this.mapped(paperId)) === null) return;
    const { map, key: id } = this.slot(paperId);
    await changeJsonRows(this.fs, map, (rows) => rows.filter((r) => r.paperId !== id));
  }

  /** The papers whose key predates the prefix: the owner's app re-keys them (`rekeyPaper`). */
  async oldKeyed(): Promise<string[]> {
    await this.ready();
    const open = activeOrNone(this.active);
    if (!open) return [];
    const { rows } = await readJsonRows(this.fs, localMapOf(open, PAPER_SHARE_KEYS));
    return rows
      .filter((r) => typeof r.shareKey === "string" && !r.shareKey.startsWith(PAPER_KEY))
      .map((r) => paperIdOf(open, String(r.paperId)));
  }

  /** The paper's project map ("" with no project open) and its row id there. */
  private slot(paperId: string): { map: string; key: string } {
    const { project, key } = paperSlot(paperId, this.active);
    return { map: project ? localMapOf(project, PAPER_SHARE_KEYS) : "", key };
  }

  private async mapped(paperId: string): Promise<string | null> {
    const { map, key: id } = this.slot(paperId);
    if (!map) return null;
    const { rows } = await readJsonRows(this.fs, map);
    const key = rows.find((r) => r.paperId === id)?.shareKey;
    if (typeof key !== "string") return null;
    if (!isShareKey(key)) throw new Error(`${map}: "${key}" is not a share key.`);
    return key;
  }
}
