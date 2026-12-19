import type { SettingsSection } from "../file-tag-repo";
import type { ProjectSettings } from "../project-settings";

/** An in-memory settings file: nested keys, `undefined` deletes. */
export class MemorySettings implements SettingsSection {
  doc: Record<string, unknown> = {};

  get(key: readonly string[]): unknown {
    let cur: unknown = this.doc;
    for (const k of key) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined;
    return cur;
  }

  set(key: readonly string[], value: unknown): void {
    let obj = this.doc;
    for (const k of key.slice(0, -1)) obj = (obj[k] ??= {}) as Record<string, unknown>;
    const leaf = key[key.length - 1]!;
    if (value === undefined) delete obj[leaf];
    else obj[leaf] = value;
  }
}

/** In-memory project settings: one `MemorySettings` per project; every named project has a folder. */
export class MemoryProjectSettings implements ProjectSettings {
  readonly files = new Map<string, MemorySettings>();

  /** The project's settings file, made on first use. */
  of(project: string): MemorySettings {
    let file = this.files.get(project);
    if (!file) this.files.set(project, (file = new MemorySettings()));
    return file;
  }

  get(project: string, key: readonly string[]): Promise<unknown> {
    return Promise.resolve(project ? this.files.get(project)?.get(key) : undefined);
  }

  set(project: string, key: readonly string[], value: unknown): Promise<void> {
    if (project) this.of(project).set(key, value);
    return Promise.resolve();
  }
}
