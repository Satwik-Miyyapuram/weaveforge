import {
  MODS_DIR,
  checkManifest,
  createModApi,
  findMods,
  looksLikeObsidianBundle,
  runObsidianPluginBundle,
  startMod,
  type ModApi,
  type ModFiles,
  type ModFormat,
  type ModHost,
  type ModManifest,
  type ModModule,
  type ModPermission,
  type ModPlatform,
  type ObsidianSettingTabHandle,
} from "@weaveforge/mod-api";

export interface ModSwitches {
  allowCommunityMods: boolean;
  enabled: readonly string[];
}

export interface ModRuntimeDeps {
  /** The open workspace's files, or null when none is open. */
  files: () => ModFiles | null;
  appVersion: string;
  platform: ModPlatform;
  switches: () => ModSwitches;
  /** The host one mod's API is built over; `report` puts an error on its row. */
  host: (manifest: ModManifest, report: (error: unknown) => void) => ModHost;
  /** Evaluates a native ESM bundle and returns its namespace. */
  importCode: (code: string) => Promise<unknown>;
  /** Optional extra CommonJS modules (or lazy loader) exposed to Obsidian plugins via `require(...)`. */
  obsidianModules?: Record<string, unknown> | (() => Promise<Record<string, unknown>>);
  /** Adds a mod's stylesheet; returns its remover. */
  addStyle: (modId: string, css: string) => () => void;
}

/** One row in Settings → Mods. */
export interface ModStatus {
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  format?: ModFormat;
  permissions: readonly ModPermission[];
  settingTabs?: readonly ObsidianSettingTabHandle[];
  state: "off" | "running" | "error";
  errors: string[];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The module's default export, or the namespace itself when it has the hooks. */
function asModule(ns: unknown): ModModule | null {
  const candidates = [(ns as { default?: unknown } | null)?.default, ns];
  for (const c of candidates) {
    if (c && typeof (c as ModModule).onload === "function") return c as ModModule;
  }
  return null;
}

/** The manifest of an installed mod, for its row while it is off. */
async function describe(files: ModFiles, folder: string): Promise<ModStatus> {
  const text = await files.readText(`${MODS_DIR}/${folder}/manifest.json`).catch(() => null);
  let raw: unknown = null;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    // The row stays a bare folder name; enabling it shows the real error.
  }
  const check = checkManifest(raw, folder);
  if (!check.ok) return { id: folder, name: folder, permissions: [], state: "off", errors: [] };
  return row(check.manifest, "off");
}

function row(
  m: ModManifest,
  state: ModStatus["state"],
  errors: string[] = [],
  settingTabs?: readonly ObsidianSettingTabHandle[],
): ModStatus {
  return {
    id: m.id,
    name: m.name,
    version: m.version,
    description: m.description,
    author: m.author,
    format: m.format,
    permissions: m.permissions,
    ...(settingTabs && settingTabs.length > 0 ? { settingTabs } : {}),
    state,
    errors,
  };
}

/**
 * Runs the workspace's mods: `reload` stops every running mod, re-reads
 * `.weaveforge/mods/` and starts the enabled ones. A mod that cannot start is
 * an error row; nothing it does reaches the rest of the app.
 */
export function createModRuntime(deps: ModRuntimeDeps) {
  let rows: ModStatus[] = [];
  let stops: (() => void)[] = [];
  let activeRunId = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const setRow = (id: string, next: ModStatus) => {
    rows = rows.map((r) => (r.id === id ? next : r));
    notify();
  };

  function stopAll(): void {
    activeRunId += 1;
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
        // A mod that throws on the way out is still out.
      }
    }
  }

  async function start(files: ModFiles, m: ModManifest, runId: number): Promise<ModStatus | null> {
    const base = `${MODS_DIR}/${m.id}`;
    const code = await files.readText(`${base}/${m.entry}`).catch(() => null);
    if (runId !== activeRunId) return null;
    if (code === null) return row(m, "error", [`${m.entry} is missing`]);

    const report = (error: unknown) => {
      if (runId !== activeRunId) return;
      const current = rows.find((r) => r.id === m.id);
      if (current) setRow(m.id, { ...current, errors: [...current.errors, message(error)].slice(-5) });
    };
    const css = await files.readText(`${base}/styles.css`).catch(() => null);
    if (runId !== activeRunId) return null;
    const removeStyle = css ? deps.addStyle(m.id, css) : () => {};
    const { api, disposeAll } = createModApi(m, deps.host(m, report));

    const registeredTabs: ObsidianSettingTabHandle[] = [];
    let mod: ModModule | null = null;
    const isObsidian = m.format === "obsidian" || looksLikeObsidianBundle(code);
    try {
      if (isObsidian) {
        const extraModules =
          typeof deps.obsidianModules === "function" ? await deps.obsidianModules() : deps.obsidianModules;
        if (runId !== activeRunId) {
          disposeAll();
          removeStyle();
          return null;
        }
        mod = runObsidianPluginBundle(code, api as ModApi, m, {
          extraModules,
          onSettingTab: (tab) => {
            registeredTabs.push(tab);
            return () => {
              const idx = registeredTabs.indexOf(tab);
              if (idx >= 0) registeredTabs.splice(idx, 1);
            };
          },
        });
      } else {
        mod = asModule(await deps.importCode(code));
      }
    } catch (error) {
      disposeAll();
      removeStyle();
      if (runId !== activeRunId) return null;
      return row(m, "error", [message(error)]);
    }
    if (runId !== activeRunId) {
      disposeAll();
      removeStyle();
      return null;
    }
    if (!mod) {
      disposeAll();
      removeStyle();
      return row(m, "error", [`${m.entry} exports no onload`]);
    }

    const started = await startMod(mod, api);
    if (runId !== activeRunId) {
      if (started.ok) {
        try {
          started.stop();
        } catch {
          // Best-effort cleanup of a cancelled start.
        }
      }
      disposeAll();
      removeStyle();
      return null;
    }
    if (!started.ok) {
      disposeAll();
      removeStyle();
      return row(m, "error", [started.error]);
    }
    stops.push(() => {
      try {
        started.stop();
      } finally {
        disposeAll();
        removeStyle();
      }
    });
    return row(isObsidian ? { ...m, format: "obsidian" } : m, "running", [], [...registeredTabs]);
  }

  return {
    list: (): readonly ModStatus[] => rows,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stopAll,
    reset(): void {
      stopAll();
      rows = [];
      notify();
    },
    async reload(): Promise<void> {
      stopAll();
      const runId = activeRunId;
      const files = deps.files();
      if (!files) {
        rows = [];
        notify();
        return;
      }
      const switches = deps.switches();
      const folders = (await files.listDirs(MODS_DIR).catch(() => [] as string[])).sort();
      if (runId !== activeRunId) return;
      const described = await Promise.all(folders.map((f) => describe(files, f)));
      if (runId !== activeRunId) return;
      rows = described;
      const found = await findMods(files, { appVersion: deps.appVersion, platform: deps.platform, ...switches });
      if (runId !== activeRunId) return;
      for (const mod of found) {
        if (runId !== activeRunId) return;
        if (mod.status === "error") {
          const known = rows.find((r) => r.id === mod.folder);
          setRow(mod.folder, { ...(known ?? { id: mod.folder, name: mod.folder, permissions: [] }), state: "error", errors: mod.errors });
          continue;
        }
        // Rows go in as they start, so a report during onload finds its row.
        setRow(mod.manifest.id, row(mod.manifest, "running"));
        const nextRow = await start(files, mod.manifest, runId);
        if (runId !== activeRunId || !nextRow) return;
        setRow(mod.manifest.id, nextRow);
      }
      notify();
    },
  };
}

export type ModRuntime = ReturnType<typeof createModRuntime>;
