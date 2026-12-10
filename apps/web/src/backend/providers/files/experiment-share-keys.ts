/**
 * An experiment's relay share key (0.9.12): the relay id of its read-only snapshot
 * feed. Kept in the local map `.weaveforge/local/experiment-share-keys.json` under
 * the run's id, so the run file is not written for the key. Keys start with `exp-`,
 * which tells /shared the feed is an experiment.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import { EXPERIMENT_KEY, type NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { changeJsonRows, readJsonRows } from "@/lib/json-rows-file";

const MAP = ".weaveforge/local/experiment-share-keys.json";

export class FileExperimentShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly random: () => string = () => crypto.randomUUID(),
  ) {}

  async find(experimentId: string): Promise<string | null> {
    const { rows } = await readJsonRows(this.fs, MAP);
    const key = rows.find((r) => r.experimentId === experimentId)?.shareKey;
    if (typeof key !== "string") return null;
    if (!isShareKey(key)) throw new Error(`${MAP}: "${key}" is not a share key.`);
    return key;
  }

  async ensure(experimentId: string): Promise<string> {
    const existing = await this.find(experimentId);
    if (existing !== null) return existing;
    const key = `${EXPERIMENT_KEY}${this.random()}`;
    await changeJsonRows(this.fs, MAP, (rows) => [...rows.filter((r) => r.experimentId !== experimentId), { experimentId, shareKey: key }]);
    return key;
  }

  async clear(experimentId: string): Promise<void> {
    if ((await this.find(experimentId)) === null) return;
    await changeJsonRows(this.fs, MAP, (rows) => rows.filter((r) => r.experimentId !== experimentId));
  }
}
