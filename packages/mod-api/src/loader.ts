import type { Disposer, ModApi } from "./api.js";
import { appVersionAtLeast, checkManifest, type ModManifest, type ModPlatform } from "./manifest.js";

/** Mods live in the workspace, so they sync with it. */
export const MODS_DIR = ".weaveforge/mods";

/** The workspace file access the loader needs; paths are workspace-relative. */
export interface ModFiles {
  listDirs(dir: string): Promise<string[]>;
  /** The file's text, or null when it does not exist. */
  readText(path: string): Promise<string | null>;
}

export interface FindModsContext {
  appVersion: string;
  platform: ModPlatform;
  /** The "Allow community mods" switch. Off by default; off loads nothing. */
  allowCommunityMods: boolean;
  /** Ids the user turned on. */
  enabled: readonly string[];
}

export type FoundMod =
  | { folder: string; status: "ready"; manifest: ModManifest; errors: [] }
  | { folder: string; status: "error"; errors: string[] };

function failed(folder: string, errors: string[]): FoundMod {
  return { folder, status: "error", errors };
}

async function readMod(files: ModFiles, folder: string, ctx: FindModsContext): Promise<FoundMod> {
  const text = await files.readText(`${MODS_DIR}/${folder}/manifest.json`);
  if (text === null) return failed(folder, ["manifest.json is missing"]);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return failed(folder, ["manifest.json is not valid JSON"]);
  }
  const check = checkManifest(raw, folder);
  if (!check.ok) return failed(folder, check.errors);
  const { manifest } = check;
  // Obsidian plugin manifests declare an Obsidian minAppVersion (e.g. "1.4.0"),
  // not a WeaveForge version, so only enforce minAppVersion on native mods.
  if (manifest.format !== "obsidian" && !appVersionAtLeast(manifest.minAppVersion, ctx.appVersion)) {
    return failed(folder, [`needs WeaveForge ${manifest.minAppVersion} or newer`]);
  }
  if (!manifest.platforms.includes(ctx.platform)) {
    return failed(folder, [`does not run on ${ctx.platform}`]);
  }
  return { folder, status: "ready", manifest, errors: [] };
}

/** The enabled mods in the workspace, each ready to load or with the reasons it cannot. */
export async function findMods(files: ModFiles, ctx: FindModsContext): Promise<FoundMod[]> {
  if (!ctx.allowCommunityMods) return [];
  const folders = (await files.listDirs(MODS_DIR)).filter((f) => ctx.enabled.includes(f)).sort();
  return Promise.all(folders.map((folder) => readMod(files, folder, ctx)));
}

/** What a mod's entry module exports. */
export interface ModModule {
  /** `track` keeps a disposer to run when the mod stops. */
  onload(api: ModApi, track: (dispose: Disposer) => void): void | Promise<void>;
  onunload?(): void;
}

export type StartedMod = { ok: true; stop: () => void } | { ok: false; error: string };

function runAll(disposers: Disposer[]): void {
  for (const dispose of disposers.splice(0)) {
    try {
      dispose();
    } catch {
      // One bad disposer must not keep the rest registered.
    }
  }
}

/** Runs `onload`; a mod that throws is cleaned up and reported, never breaks the app. */
export async function startMod(mod: ModModule, api: ModApi): Promise<StartedMod> {
  const disposers: Disposer[] = [];
  try {
    await mod.onload(api, (dispose) => disposers.push(dispose));
  } catch (error) {
    runAll(disposers);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  return {
    ok: true,
    stop() {
      try {
        mod.onunload?.();
      } finally {
        runAll(disposers);
      }
    },
  };
}
