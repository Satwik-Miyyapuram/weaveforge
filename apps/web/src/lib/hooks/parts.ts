"use client";

import { getContainer } from "@/bootstrap";
import { useProject } from "@/features/projects/index";
import {
  citationFormatStorageKey,
  type EditorCitationFormat,
  parseEditorCitationFormat,
} from "@/lib/parts";
import { formatError } from "@/lib/format-error";
import { readStored, readStoredJson, removeStored, writeStored, writeStoredJson } from "@/lib/safe-storage";
import { logToApp } from "@/lib/error-report/app-log";
import { readProjectPref } from "@/lib/project-prefs";
import { MODULE_PREFS_KEY, type ModulePrefs, parseModulePrefs } from "@/lib/module-switches";
import { COMBINED_VIEWS_KEY, type CombinedView, parseCombinedViews } from "@/lib/combined-views";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { buildModuleRegistry, type ModuleRegistry } from "@/registry";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

// --- use-citation-format-preference ---
/**
 * Per-project cite-format memory (Phase C2). Follows the active project from
 * {@link useProject} so switching projects loads/saves the correct key.
 * 0.9.15: a project's choice lives in its settings file (the old browser key seeds it once);
 * with no project open it stays in the browser.
 * SSR-safe: first render uses the wikilink default until storage is read.
 */
export function useCitationFormatPreference(): [
  EditorCitationFormat,
  (value: EditorCitationFormat) => void,
] {
  const { current } = useProject();
  const projectId = current?.id ?? null;
  const [format, setFormat] = useState<EditorCitationFormat>("wikilink");

  useEffect(() => {
    const key = citationFormatStorageKey(projectId);
    if (!projectId) {
      setFormat(parseEditorCitationFormat(readStored(key)));
      return;
    }
    let live = true;
    const legacy = { read: () => readStored(key), drop: () => removeStored(key) };
    readProjectPref(getContainer().settings.projectPrefs, projectId, "citeFormat", legacy)
      .then((value) => live && setFormat(parseEditorCitationFormat(value)))
      .catch((err: unknown) => logToApp({ level: "warn", source: "settings", message: "Reading the cite format failed.", detail: formatError(err) }));
    return () => {
      live = false;
    };
  }, [projectId]);

  const update = useCallback(
    (value: EditorCitationFormat) => {
      setFormat(value);
      if (!projectId) {
        writeStored(citationFormatStorageKey(projectId), value);
        return;
      }
      getContainer()
        .settings.projectPrefs.set(projectId, "citeFormat", value)
        .catch((err: unknown) => logToApp({ level: "warn", source: "settings", message: "Saving the cite format failed.", detail: formatError(err) }));
    },
    [projectId],
  );

  return [format, update];
}

// --- use-detail-view ---
/**
 * True when the current route is an individual detail view — a single paper,
 * note, or experiment — rather than a list.
 *
 * On these the sub-tab strip and the swipe-between-tabs gesture are noise: the
 * detail has its own header and Back control, and a horizontal swipe over a
 * paper should not flip the user to Lists or Graph. The shell hides that chrome
 * and disables the gesture when this is true.
 *
 * Detail state is URL-driven per feature:
 *   - papers:      /papers?paper=<id>
 *   - notes/vault: /notes?page=<id>
 *   - experiments: /experiments/<id>   (a distinct route, not the list)
 */
export function useIsDetailView(): boolean {
  const pathname = usePathname() ?? "";
  const params = useSearchParams();

  if (pathname.startsWith("/papers") && params.get("paper")) return true;
  if (pathname.startsWith("/notes") && params.get("page")) return true;
  if (pathname.startsWith("/reader")) return true;
  if (pathname.startsWith("/report") && params.get("section")) return true;
  // /experiments/<id> — a segment after the base path. The bare list is
  // "/experiments" (optionally with a query string), never "/experiments/".
  if (/^\/experiments\/[^/?#]+/.test(pathname)) return true;

  return false;
}

// --- use-nav-groups ---
/**
 * The module registry, built once per mount instead of once per component.
 *
 * Three shell components — the tab bar, the sub-tab strip and the swipe
 * gesture — each carried the same `useMemo(() => buildModuleRegistry(
 * getContainer().integrationConfig), [])`. Building it three times bought
 * nothing but three copies of the wiring to keep in step.
 *
 * `integrationConfig` is fixed at container construction, so it is not a
 * dependency; only the module switches are.
 *
 * `getContainer()` during render is safe by contract here and the contract is
 * worth stating: these components only mount inside `AppShell`, below
 * `PrivacyDisclaimerGate`, which is what calls `ensureContainer()`. Nothing
 * that renders above that gate may call this hook.
 */
export function useModuleRegistry(): ModuleRegistry {
  const prefs = useModulePrefs();
  const views = useCombinedViews();
  return useMemo(() => buildModuleRegistry(getContainer().integrationConfig, prefs, views), [prefs, views]);
}

/** Settings key of the switched-off module ids. */
export const MODULES_DISABLED_KEY: readonly string[] = [...MODULE_PREFS_KEY, "disabled"];

/**
 * The module switches in settings.json, the one registry input that changes
 * while the page lives. The snapshot is the `disabled` list itself: `set`
 * writes nested keys in place, so the `modules` object keeps its identity while
 * the list it holds is replaced. Same list, same prefs object.
 */
export function useModulePrefs(): ModulePrefs {
  const rawDisabled = useSyncExternalStore(
    (listener) => workspaceSettings.subscribe(listener),
    () => workspaceSettings.get(MODULES_DISABLED_KEY),
    () => undefined,
  );
  return useMemo(() => parseModulePrefs({ disabled: rawDisabled }), [rawDisabled]);
}

/** The combined views in settings.json; same stored list, same array. */
export function useCombinedViews(): CombinedView[] {
  const raw = useSyncExternalStore(
    (listener) => workspaceSettings.subscribe(listener),
    () => workspaceSettings.get(COMBINED_VIEWS_KEY),
    () => undefined,
  );
  return useMemo(() => parseCombinedViews(raw), [raw]);
}

/** The grouped nav items alone, for the components that only read those. */
export function useNavGroups(): ModuleRegistry["navGroups"] {
  return useModuleRegistry().navGroups;
}

// --- use-persisted-state ---
/**
 * `key` for one project: a filter saved in project A is not one in project B.
 * With no project chosen the plain key stands.
 */
export function projectScopedKey(key: string, projectId: string | null | undefined): string {
  return projectId ? `${key}.${projectId}` : key;
}

/**
 * useState that persists to localStorage under `key` (JSON). SSR-safe: the
 * server and first client render use `initial`; the stored value is applied in
 * an effect after mount (avoids hydration mismatch). Writes are best-effort.
 *
 * When `key` changes the value is read again from the new key, or reset to
 * `initial` when nothing is stored there. Nothing is written to a key until it
 * has been read, so the old key's value never lands under the new one; only
 * the setter writes.
 */
export function usePersistedState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  // Callers pass literals like `[]`, a new array each render: read it, do not
  // depend on it.
  const initialRef = useRef(initial);

  useEffect(() => {
    // JSON never parses to undefined, so undefined means "nothing usable stored".
    const stored = readStoredJson<T | undefined>(key, undefined);
    setValue(stored !== undefined ? stored : initialRef.current);
    setLoadedKey(key);
  }, [key]);

  // The setter writes at once, not in an effect: a set in the same batch that
  // unmounts the owner (a form clearing its draft as its dialog closes) never renders.
  const loaded = useRef<string | null>(null);
  loaded.current = loadedKey;
  const setAndStore = useCallback(
    (next: T) => {
      setValue(next);
      if (loaded.current === key) writeStoredJson(key, next);
    },
    [key],
  );

  return [value, setAndStore];
}

// --- use-submit ---
/**
 * The shape every add/edit form in the app shares: disable while the work is in
 * flight, show whatever it threw, and never leave the button stuck on "Adding…".
 *
 * `action` throwing is how a form reports a validation failure — the message is
 * what the user sees. `submit` resolves true only when the action succeeded,
 * so a caller can close its dialog on success and keep it open on failure.
 */
export function useSubmit(action: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref, not state: a second click in the same tick must see the first one.
  const busyRef = useRef(false);

  async function submit(e?: React.FormEvent): Promise<boolean> {
    e?.preventDefault();
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(formatError(err));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return { busy, error, setError, submit };
}

// --- use-workspace-route ---
/** The editor workspace route, the one screen the shell renders full-bleed. */
export const WORKSPACE_PATH = "/workspace";

/**
 * True on the editor workspace route.
 *
 * `/workspace` is the one screen that is a workspace rather than a page: it
 * owns the whole window (a 48px icon rail, its own explorer, panes down to a
 * status bar on the bottom edge). The shell therefore changes shape there —
 * the primary nav renders as the rail, the content gets no padding and no
 * sub-nav strip, and the screen sizes itself against `100dvh` instead of
 * against a horizontal inset token.
 *
 * Deliberately reads `usePathname` rather than the nav-pending effective path:
 * the shell must not go full-bleed while a navigation *towards* `/workspace`
 * is still in flight, or the screen being left would collapse on its way out.
 */
export function useWorkspaceRoute(): boolean {
  const pathname = usePathname() ?? "";
  return pathname === WORKSPACE_PATH || pathname.startsWith(`${WORKSPACE_PATH}/`);
}
