"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Project } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { folderRestored } from "@/features/workspace/application/workspace-folder";
import { readDeviceSnapshot, writeDeviceSnapshot } from "@/lib/cache/parts";
import { clearAllScreenCaches } from "@/lib/cache/parts-2";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection } from "@/lib/format-error";
import { readStored, removeStored, writeStored } from "@/lib/safe-storage";

const STORAGE_KEY = "thesis.projectId";
const SNAPSHOT = "projects";

let activeProjectSwitcher: ((id: string | null) => void) | null = null;

/**
 * Switch the active project through the mounted `ProjectProvider` so screen caches,
 * auto-indexing, search index, storage, and React state stay in sync. Returns false
 * when no provider is mounted.
 */
export function switchActiveProject(id: string | null): boolean {
  if (!activeProjectSwitcher) return false;
  activeProjectSwitcher(id);
  return true;
}

export interface ProjectState {
  projects: Project[];
  current: Project | null;
  loading: boolean;
  /**
   * True while `projects` is the list saved on this device at the last run,
   * painted before the database has started. Edits wait until it is false.
   */
  fromSnapshot?: boolean;
  setProject: (id: string | null) => void;
  refresh: () => Promise<Project[]>;
  /** The project left when going back to the projects screen; outlined there. */
  previousId?: string | null;
}

/**
 * Exported for tests. `useProject` throws outside a provider, but the provider
 * itself reaches for the container — so a hook test that only needs a project
 * id (the screen-data hook does) would otherwise have to build an application
 * to render one hook. Wrapping the probe in this context is the honest
 * smaller dependency: the test is asserting what the hook does with a project,
 * not how a project is chosen.
 */
export const ProjectContext = createContext<ProjectState | null>(null);

/**
 * The first project load: fetch the list, reopen the stored project if it
 * still exists, and always end the loading state. A failed fetch is logged
 * instead of being left as an unhandled rejection.
 *
 * `selected` is the project already open from the saved list: it is not
 * selected again (that would clear the screen caches twice), and it is closed
 * when the live list no longer has it. With no stored project to reopen and
 * just one project in the workspace, that one opens (a 0.9.7 id is gone once
 * projects are named after their folder).
 */
export async function loadInitialProject(io: {
  refresh: () => Promise<Project[]>;
  storedId: () => string | null;
  select: (id: string | null) => void;
  done: () => void;
  selected?: () => string | null;
}): Promise<void> {
  try {
    const list = await io.refresh();
    const stored = io.storedId();
    const open = io.selected?.() ?? null;
    const only = list.length === 1 ? list[0]!.id : null;
    const pick = stored && list.some((p) => p.id === stored) ? stored : only;
    if (pick) {
      if (open !== pick) io.select(pick);
    } else if (open !== null) {
      io.select(null);
    }
  } catch (err) {
    logToApp({
      level: "warn",
      source: "projects",
      message: "Could not load projects",
      detail: describeRejection(err),
    });
  } finally {
    io.done();
  }
}

/**
 * Holds the list of projects and the current selection. Selecting a project
 * writes its id into the container's projectContext (re-scoping every repo) and
 * persists it to localStorage.
 */
export function ProjectProvider({ children }: { children: React.ReactNode }) {
  // On desktop and phone the list saved at the last run paints at once; the
  // live list replaces it when the database is up.
  const [saved] = useState(() => readDeviceSnapshot<Project[]>(SNAPSHOT));
  const [projects, setProjects] = useState<Project[]>(() => saved ?? []);
  // The project open at the last run is current on the first render, not after
  // an effect: a parent's effects run after its children's, so every screen's
  // first load ran with no project and then again once it arrived. Its screen
  // caches are its own, so this first open keeps them.
  const [currentId, setCurrentId] = useState<string | null>(() => {
    const stored = readStored(STORAGE_KEY);
    const id = stored && saved?.some((p) => p.id === stored) ? stored : null;
    if (id) getContainer().projects.context.projectId = id;
    return id;
  });
  const [loading, setLoading] = useState(() => saved == null);
  const [fromSnapshot, setFromSnapshot] = useState(() => saved != null);
  const selectedRef = useRef<string | null>(currentId);
  const [previousId, setPreviousId] = useState<string | null>(null);

  const apply = useCallback((id: string | null) => {
    // The background PDF run belongs to the project it started in (xstate-03).
    if (getContainer().projects.context.projectId !== id) {
      void import("@/features/search/application/parts-1").then((m) => m.stopAutoIndex());
      getContainer().search?.invalidate();
    }
    clearAllScreenCaches();
    getContainer().projects.context.projectId = id;
    getContainer().projects.watchProject(id);
    // Blocked storage must not stop the switch: the choice lasts this session.
    if (id) writeStored(STORAGE_KEY, id);
    else removeStored(STORAGE_KEY);
    if (!id && selectedRef.current) setPreviousId(selectedRef.current);
    selectedRef.current = id;
    setCurrentId(id);
  }, []);

  const refresh = useCallback(async () => {
    // Files mode lists the projects from the workspace folder, so wait for the
    // remembered one. At once in a browser; capped on desktop.
    await folderRestored();
    const list = await getContainer().projects.listProjects();
    setProjects(list);
    writeDeviceSnapshot(SNAPSHOT, list);
    return list;
  }, []);

  useEffect(() => {
    activeProjectSwitcher = apply;
    return () => {
      if (activeProjectSwitcher === apply) activeProjectSwitcher = null;
    };
  }, [apply]);

  useEffect(() => {
    if (selectedRef.current) getContainer().projects.watchProject(selectedRef.current);
    void loadInitialProject({
      refresh,
      storedId: () => readStored(STORAGE_KEY),
      select: apply,
      selected: () => selectedRef.current,
      done: () => {
        setLoading(false);
        setFromSnapshot(false);
      },
    });
  }, [refresh, apply, saved]);

  const value = useMemo(() => {
    const current = projects.find((p) => p.id === currentId) ?? null;
    return { projects, current, loading, fromSnapshot, setProject: apply, refresh, previousId };
  }, [projects, currentId, loading, fromSnapshot, apply, refresh, previousId]);

  return (
    <ProjectContext.Provider value={value}>
      {children}
    </ProjectContext.Provider>
  );
}

export function useProject(): ProjectState {
  const c = useContext(ProjectContext);
  if (!c) throw new Error("useProject must be used within a ProjectProvider.");
  return c;
}
