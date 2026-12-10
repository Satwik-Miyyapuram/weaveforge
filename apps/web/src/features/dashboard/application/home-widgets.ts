"use client";

/**
 * 0.9.12 Home: one ordered list of widgets, each switched on or off. The list
 * lives in the workspace settings file, so desktop and phone share it.
 */
import { useCallback, useSyncExternalStore } from "react";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";

export type HomeWidgetId =
  | "continue" | "focus" | "attention" | "team" | "progress" | "pinned" | "recent-log"
  | "reading-queue" | "deadlines" | "quick-note" | "library" | "experiments" | "check-in" | "graph-peek";

export interface HomeWidget {
  id: HomeWidgetId;
  on: boolean;
}

/** Default order and state; `team` shows only for supervisors. */
export const HOME_WIDGETS: readonly { id: HomeWidgetId; label: string; on: boolean }[] = [
  { id: "continue", label: "Continue", on: true },
  { id: "focus", label: "This week's focus", on: true },
  { id: "attention", label: "Needs attention", on: true },
  { id: "team", label: "Your students", on: true },
  { id: "progress", label: "Plan progress", on: true },
  { id: "pinned", label: "Pinned", on: true },
  { id: "recent-log", label: "Recent log", on: true },
  { id: "reading-queue", label: "Reading queue", on: false },
  { id: "deadlines", label: "Deadlines", on: false },
  { id: "quick-note", label: "Quick note", on: false },
  { id: "library", label: "Library stats", on: false },
  { id: "experiments", label: "Experiments", on: false },
  { id: "check-in", label: "Check-in", on: false },
  { id: "graph-peek", label: "Graph peek", on: false },
];

export const homeWidgetLabel = (id: HomeWidgetId): string =>
  HOME_WIDGETS.find((w) => w.id === id)?.label ?? id;

/** The saved list merged over the defaults: unknown ids drop, new widgets append. */
export function resolveHomeWidgets(saved: unknown, supervises: boolean): HomeWidget[] {
  const known = HOME_WIDGETS.filter((w) => supervises || w.id !== "team");
  const out: HomeWidget[] = [];
  const seen = new Set<string>();
  if (Array.isArray(saved)) {
    for (const item of saved) {
      const id = (item as { id?: unknown } | null)?.id;
      const def = known.find((w) => w.id === id);
      if (!def || seen.has(def.id)) continue;
      const flag = (item as { on?: unknown }).on;
      seen.add(def.id);
      out.push({ id: def.id, on: typeof flag === "boolean" ? flag : def.on });
    }
  }
  for (const def of known) if (!seen.has(def.id)) out.push({ id: def.id, on: def.on });
  return out;
}

export function moveHomeWidget(list: readonly HomeWidget[], from: number, to: number): HomeWidget[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

export function toggleHomeWidget(list: readonly HomeWidget[], id: HomeWidgetId): HomeWidget[] {
  return list.map((w) => (w.id === id ? { ...w, on: !w.on } : w));
}

export const HOME_WIDGETS_KEY = ["home", "widgets"] as const;
export const HOME_FOCUS_KEY = ["home", "focus"] as const;

const subscribe = (listener: () => void) => workspaceSettings.subscribe(listener);
const readRaw = () => workspaceSettings.get(HOME_WIDGETS_KEY);
const readFocus = () => {
  const v = workspaceSettings.get(HOME_FOCUS_KEY);
  return typeof v === "string" ? v : "";
};

// The resolved list is rebuilt only when the stored value changes, so the
// external-store snapshot stays stable between renders.
let lastRaw: unknown = Symbol("unset");
let lastSupervises = false;
let lastList: HomeWidget[] = [];
function resolved(supervises: boolean): HomeWidget[] {
  const raw = readRaw();
  if (raw !== lastRaw || supervises !== lastSupervises) {
    lastRaw = raw;
    lastSupervises = supervises;
    lastList = resolveHomeWidgets(raw, supervises);
  }
  return lastList;
}

/** The Home widget list and its setter (`null` resets to the default). */
export function useHomeWidgets(supervises: boolean): [HomeWidget[], (next: HomeWidget[] | null) => void] {
  const list = useSyncExternalStore(subscribe, () => resolved(supervises), () => resolved(supervises));
  const set = useCallback((next: HomeWidget[] | null) => {
    workspaceSettings.set(HOME_WIDGETS_KEY, next === null ? undefined : next.map((w) => ({ id: w.id, on: w.on })));
  }, []);
  return [list, set];
}

/** The user's own "This week's focus" line. */
export function useHomeFocus(): [string, (text: string) => void] {
  const text = useSyncExternalStore(subscribe, readFocus, () => "");
  return [text, useCallback((next: string) => workspaceSettings.set(HOME_FOCUS_KEY, next.trim()), [])];
}
