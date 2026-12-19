/**
 * An experiment's relay share key (0.9.12): the relay id of its read-only snapshot
 * feed. Kept in its project's local map `<project>/.weaveforge/local/experiment-share-keys.json`
 * (0.9.15) under the run's id, so the run file is not written for the key. Keys start with `exp-`,
 * which tells /shared the feed is an experiment.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import { isShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import { EXPERIMENT_KEY, type NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { changeJsonRows, readJsonRows } from "@/lib/json-rows-file";
import type { RootLike } from "./file-entity-store";
import { EXPERIMENT_SHARE_KEYS, localMapOf } from "./project-local-maps";
import { paperSlot } from "./project-settings";

export class FileExperimentShareKeys implements NoteShareKeys {
  constructor(
    private readonly fs: IWorkspaceFs,
    private readonly active: RootLike,
    private readonly random: () => string = () => crypto.randomUUID(),
    /** Awaited first: moves the 0.9.14 workspace map into the project maps. */
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async find(experimentId: string): Promise<string | null> {
    await this.ready();
    const { map, key: id } = this.slot(experimentId);
    if (!map) return null;
    const { rows } = await readJsonRows(this.fs, map);
    const key = rows.find((r) => r.experimentId === id)?.shareKey;
    if (typeof key !== "string") return null;
    if (!isShareKey(key)) throw new Error(`${map}: "${key}" is not a share key.`);
    return key;
  }

  async ensure(experimentId: string): Promise<string> {
    const existing = await this.find(experimentId);
    if (existing !== null) return existing;
    const { map, key: id } = this.slot(experimentId);
    if (!map) throw new Error("Open a project to share this experiment.");
    const key = `${EXPERIMENT_KEY}${this.random()}`;
    await changeJsonRows(this.fs, map, (rows) => [...rows.filter((r) => r.experimentId !== id), { experimentId: id, shareKey: key }]);
    return key;
  }

  async clear(experimentId: string): Promise<void> {
    if ((await this.find(experimentId)) === null) return;
    const { map, key: id } = this.slot(experimentId);
    await changeJsonRows(this.fs, map, (rows) => rows.filter((r) => r.experimentId !== id));
  }

  /** The run's project map ("" with no project open) and its row id there. */
  private slot(experimentId: string): { map: string; key: string } {
    const { project, key } = paperSlot(experimentId, this.active);
    return { map: project ? localMapOf(project, EXPERIMENT_SHARE_KEYS) : "", key };
  }
}
