"use client";

import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { ScreenActiveContext, useScreenActive } from "@/lib/hooks/use-screen-active";
import { RouteError } from "./route-error";

/**
 * Screens kept mounted behind the others, like the workspace (`WorkspaceHost`).
 *
 * A route page is thrown away when the person goes to another screen, and
 * coming back builds it again. For Papers that is its whole card grid: leaving
 * it and coming back cost ~110 ms of unmount and mount, with the data already
 * in the screen cache. So a kept route's page does not render its screen
 * itself: `KeepAliveRoute` hands the screen to the provider, which renders it
 * in a host beside the routes. Another screen only hides it (`display: none`,
 * `inert`, `useScreenActive() === false`), and coming back shows it as it was.
 *
 * The screen still loads with its own route's chunk: the page passes it in, so
 * the shell imports none of it.
 *
 * At most the last two screens shown are kept (LRU): a route registers each
 * time it is shown, so it becomes the most recent, and a third distinct screen
 * drops the least recently shown one, which unmounts. The screen on view always
 * counts as the most recent. Only for the current project: a project switch
 * drops them all. On the phone layout too: there a Papers revisit cost ~330 ms,
 * against ~6 MB of heap to keep it.
 */
type Registry = {
  projectId: string;
  register: (path: string, scope: string, node: ReactNode) => void;
};

const KeepAliveContext = createContext<Registry | null>(null);

type Entry = { scope: string; node: ReactNode };
type Kept = { projectId: string; entries: ReadonlyMap<string, Entry> };

/** How many screens stay mounted: the last two shown. */
const KEPT_LIMIT = 2;
/** Drop hidden kept routes after this long away so they do not hold DOM/RAM indefinitely. */
const HIDDEN_KEEP_ALIVE_MS = 15_000;

export function KeepAliveProvider({
  pathname,
  projectId,
  children,
}: {
  pathname: string;
  projectId: string;
  children: ReactNode;
}) {
  const [kept, setKept] = useState<Kept>({ projectId, entries: new Map() });
  // Hosts that were hidden once; showing one again must not replay its entrance animations.
  const hidden = useRef(new Set<string>());
  // A switch of project drops what was kept. Done
  // while rendering, so the last project's screen never renders against the
  // new one.
  if (kept.projectId !== projectId) {
    setKept({ projectId, entries: new Map() });
    hidden.current.clear();
  }

  // Evict hidden keep-alive routes after HIDDEN_KEEP_ALIVE_MS (or immediately when the tab/window hides)
  // so sustained work on one route or inside /workspace does not keep hidden routes resident in RAM.
  useEffect(() => {
    const isShown = (path: string) => pathname === path || pathname === `${path}/`;
    const evictHidden = () => {
      setKept((prev) => {
        if (prev.projectId !== projectId) return prev;
        let changed = false;
        const next = new Map(prev.entries);
        for (const path of prev.entries.keys()) {
          if (!isShown(path)) {
            next.delete(path);
            hidden.current.delete(`${projectId}:${path}`);
            changed = true;
          }
        }
        return changed ? { projectId, entries: next } : prev;
      });
    };
    let hasHidden = false;
    for (const path of kept.entries.keys()) {
      if (!isShown(path)) {
        hasHidden = true;
        break;
      }
    }
    if (!hasHidden) return;
    const timer = setTimeout(evictHidden, HIDDEN_KEEP_ALIVE_MS);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") evictHidden();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [pathname, projectId, kept.entries]);

  const register = useCallback((path: string, scope: string, node: ReactNode) => {
    setKept((prev) => {
      if (prev.projectId !== projectId) return prev;
      // Re-insert so this path moves to the end: a Map keeps insertion order,
      // so the first keys are the least recently shown.
      const entries = new Map(prev.entries);
      entries.delete(path);
      entries.set(path, { scope, node });
      for (const key of entries.keys()) {
        if (entries.size <= KEPT_LIMIT) break;
        entries.delete(key);
        hidden.current.delete(`${projectId}:${key}`);
      }
      return { projectId, entries };
    });
  }, [projectId]);

  const registry = useMemo(() => ({ projectId, register }), [projectId, register]);

  return (
    <KeepAliveContext.Provider value={registry}>
      {children}
      {[...kept.entries].map(([path, { scope, node }]) => {
        // `trailingSlash` export: either spelling is the same route.
        const shown = pathname === path || pathname === `${path}/`;
        const key = `${kept.projectId}:${path}`;
        if (!shown) hidden.current.add(key);
        const revisit = shown && hidden.current.has(key);
        return (
          <div
            key={key}
            className="keep-alive-host"
            data-shown={shown ? "" : undefined}
            data-revisit={revisit ? "" : undefined}
            inert={!shown}
          >
            <ScreenActiveContext.Provider value={shown}>
              <KeptBoundary scope={scope}>{node}</KeptBoundary>
            </ScreenActiveContext.Provider>
          </div>
        );
      })}
    </KeepAliveContext.Provider>
  );
}

/**
 * A kept route's page. Hands its screen to the provider and renders nothing in
 * the route's place; without a provider it renders
 * the screen right here, like any other page.
 */
export function KeepAliveRoute({ path, scope, children }: { path: string; scope: string; children: ReactNode }) {
  const registry = useContext(KeepAliveContext);
  useLayoutEffect(() => {
    registry?.register(path, scope, children);
  }, [registry, path, scope, children]);
  return registry ? null : children;
}

/**
 * `value` as of the last render on show. A kept screen still re-renders while
 * hidden, and URL state such as `useSearchParams()` then belongs to whatever
 * screen is up, which must not close the paper this one has open.
 */
export function useWhileShown<T>(value: T): T {
  const active = useScreenActive();
  const [kept, setKept] = useState(value);
  if (active && kept !== value) setKept(value);
  return active ? value : kept;
}

/**
 * The kept screen renders outside its route, so its route's `error.tsx` cannot
 * catch it. This stands in, so a broken screen stays one broken screen rather
 * than the app-level error.
 */
class KeptBoundary extends Component<{ scope: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <RouteError scope={this.props.scope} error={error} reset={() => this.setState({ error: null })} />;
  }
}
