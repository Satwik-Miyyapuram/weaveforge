import type { FeatureModule } from "@weaveforge/core";

/**
 * Which modules the person has switched off, kept under `modules` in the
 * workspace settings file (`.weaveforge/settings.json`).
 */
export interface ModulePrefs {
  disabled: readonly string[];
}

/** Settings key of the module switches. */
export const MODULE_PREFS_KEY = ["modules"] as const;

/** Home, Workspace and Settings: the app has no way back without them. */
export const LOCKED_MODULE_IDS: ReadonlySet<string> = new Set(["dashboard", "editor-workspace", "settings"]);

/** The stored value as prefs; anything malformed reads as "nothing off". */
export function parseModulePrefs(raw: unknown): ModulePrefs {
  const disabled = (raw as { disabled?: unknown } | null)?.disabled;
  if (!Array.isArray(disabled)) return { disabled: [] };
  return { disabled: disabled.filter((id): id is string => typeof id === "string") };
}

/**
 * The modules left on: not switched off (unless locked), and every module
 * they `requires` is itself on. A requirement that is missing or part of a
 * cycle counts as off.
 */
export function switchedOnModules<T extends FeatureModule>(mods: readonly T[], prefs: ModulePrefs): T[] {
  const byId = new Map(mods.map((m) => [m.id, m]));
  const memo = new Map<string, boolean>();
  const on = (id: string): boolean => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    memo.set(id, false); // a cycle back to here reads as off
    const m = byId.get(id);
    const result =
      !!m &&
      (LOCKED_MODULE_IDS.has(id) || !prefs.disabled.includes(id)) &&
      (m.requires ?? []).every(on);
    memo.set(id, result);
    return result;
  };
  return mods.filter((m) => on(m.id));
}

/** One row of the Settings → Modules list. */
export interface ModuleSwitchRow {
  id: string;
  title: string;
  /** Home, Workspace and Settings: shown, never switchable. */
  locked: boolean;
  /** Whether the module is running now. */
  on: boolean;
  /** Required modules that are off, keeping this one off. */
  blockedBy: string[];
}

export function moduleSwitchRows(mods: readonly FeatureModule[], prefs: ModulePrefs): ModuleSwitchRow[] {
  const onIds = new Set(switchedOnModules(mods, prefs).map((m) => m.id));
  return mods.map((m) => ({
    id: m.id,
    title: m.title,
    locked: LOCKED_MODULE_IDS.has(m.id),
    on: onIds.has(m.id),
    blockedBy: (m.requires ?? []).filter((r) => !onIds.has(r)),
  }));
}

/** The prefs with `id` switched on or off; locked modules never go off. */
export function switchModule(prefs: ModulePrefs, id: string, on: boolean): ModulePrefs {
  const rest = prefs.disabled.filter((d) => d !== id);
  if (on || LOCKED_MODULE_IDS.has(id)) return { disabled: rest };
  return { disabled: [...rest, id] };
}

/** The modules now on that would go off along with `id`, for the confirm prompt. */
export function goesOffWith<T extends FeatureModule>(mods: readonly T[], prefs: ModulePrefs, id: string): T[] {
  const after = new Set(switchedOnModules(mods, switchModule(prefs, id, false)).map((m) => m.id));
  return switchedOnModules(mods, prefs).filter((m) => m.id !== id && !after.has(m.id));
}

export type ModulePresetId = "reader" | "thesis" | "lab";

/**
 * One-click starting points on Settings → Modules. `keep` lists the modules
 * a preset leaves on (locked ones always stay on); `off` the ones it turns
 * off. Exactly one of the two is set.
 */
export const MODULE_PRESETS: readonly { id: ModulePresetId; label: string; keep?: readonly string[]; off?: readonly string[] }[] = [
  { id: "reader", label: "Reader", keep: ["papers", "vault", "reading-lists", "wiki", "graph"] },
  { id: "thesis", label: "Thesis", off: ["experiments", "logbook", "org"] },
  { id: "lab", label: "Lab", off: [] },
];

/** The prefs a preset gives for these modules. */
export function presetPrefs(mods: readonly FeatureModule[], preset: ModulePresetId): ModulePrefs {
  const p = MODULE_PRESETS.find((x) => x.id === preset);
  if (!p) return { disabled: [] };
  const off = (id: string) => (p.keep ? !p.keep.includes(id) : (p.off ?? []).includes(id));
  return { disabled: mods.map((m) => m.id).filter((id) => !LOCKED_MODULE_IDS.has(id) && off(id)) };
}

/** The preset these prefs match, if any. Ids of modules not in the build are ignored. */
export function presetOf(mods: readonly FeatureModule[], prefs: ModulePrefs): ModulePresetId | undefined {
  const known = new Set(mods.map((m) => m.id));
  const key = (d: readonly string[]) => d.filter((id) => known.has(id) && !LOCKED_MODULE_IDS.has(id)).sort().join(",");
  const mine = key(prefs.disabled);
  return MODULE_PRESETS.find((p) => key(presetPrefs(mods, p.id).disabled) === mine)?.id;
}
