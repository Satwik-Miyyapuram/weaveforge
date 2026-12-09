/**
 * A paper's relay share key (0.9.12): the relay id of its summary's shared copy.
 * Kept in the local map `.weaveforge/local/paper-share-keys.json` under the
 * paper's id (an id-less paper is stamped first), so the paper file is not
 * written for the key and a rename or move keeps the share.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey, newShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import { PAPER_KEY, type NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import type { PaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";
import { changeJsonRows, readJsonRows } from "@/lib/json-rows-file";

const MAP = ".weaveforge/local/paper-share-keys.json";

export class FilePaperShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly papers: PaperShareKeys,
    private readonly random: () => string = newShareKey,
  ) {}

  async find(ref: string): Promise<string | null> {
    return this.mapped(await this.papers.shareKeyOf(ref));
  }

  async ensure(ref: string): Promise<string> {
    const paperId = await this.papers.shareKey(ref);
    const existing = await this.mapped(paperId);
    // A key from before the prefix reads as a note on the recipient's side, so it is
    // replaced; the caller moves the old key's grants (`find` gave it the old key).
    if (existing?.startsWith(PAPER_KEY)) return existing;
    const key = `${PAPER_KEY}${this.random()}`;
    await changeJsonRows(this.fs, MAP, (rows) => [...rows.filter((r) => r.paperId !== paperId), { paperId, shareKey: key }]);
    return key;
  }

  async clear(ref: string): Promise<void> {
    const paperId = await this.papers.shareKeyOf(ref);
    if ((await this.mapped(paperId)) === null) return;
    await changeJsonRows(this.fs, MAP, (rows) => rows.filter((r) => r.paperId !== paperId));
  }

  /** The papers whose key predates the prefix: the owner's app re-keys them (`rekeyPaper`). */
  async oldKeyed(): Promise<string[]> {
    const { rows } = await readJsonRows(this.fs, MAP);
    return rows
      .filter((r) => typeof r.shareKey === "string" && !r.shareKey.startsWith(PAPER_KEY))
      .map((r) => String(r.paperId));
  }

  private async mapped(paperId: string): Promise<string | null> {
    const { rows } = await readJsonRows(this.fs, MAP);
    const key = rows.find((r) => r.paperId === paperId)?.shareKey;
    if (typeof key !== "string") return null;
    if (!isShareKey(key)) throw new Error(`${MAP}: "${key}" is not a share key.`);
    return key;
  }
}
