import type { FeatureModule, NavItem } from "@weaveforge/core";

/**
 * A nav entry hosting several modules as tabs, e.g. Library = Papers + Notes.
 * Kept under `views` in the workspace settings file.
 */
export interface CombinedView {
  id: string;
  label: string;
  icon?: string;
  modules: readonly string[];
}

/** Settings key of the combined views. */
export const COMBINED_VIEWS_KEY: readonly string[] = ["views"];

/** The stored value as views; malformed entries and repeated ids are dropped. */
export function parseCombinedViews(raw: unknown): CombinedView[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const views: CombinedView[] = [];
  for (const v of raw as { id?: unknown; label?: unknown; icon?: unknown; modules?: unknown }[]) {
    if (!v || typeof v.id !== "string" || !v.id || typeof v.label !== "string" || !Array.isArray(v.modules)) continue;
    if (seen.has(v.id)) continue;
    seen.add(v.id);
    const view: CombinedView = { id: v.id, label: v.label, modules: v.modules.filter((m): m is string => typeof m === "string") };
    if (typeof v.icon === "string") view.icon = v.icon;
    views.push(view);
  }
  return views;
}

export function combinedViewPath(id: string): string {
  return `/view?id=${encodeURIComponent(id)}`;
}

/** The view's modules that are on, in the view's order. */
export function viewModules<T extends FeatureModule>(view: CombinedView, modules: readonly T[]): T[] {
  return view.modules.flatMap((id) => modules.filter((m) => m.id === id));
}

/**
 * The nav groups with each view in its members' place: the view's entry goes
 * where the first member's entry was, and the members' own entries leave the
 * nav. A group left empty goes. A view with no member on changes nothing.
 */
export function applyCombinedViews<G extends { key: string; items: NavItem[] }>(
  groups: readonly G[],
  views: readonly CombinedView[],
  modules: readonly FeatureModule[],
): G[] {
  let out = groups.map((g) => ({ ...g, items: [...g.items] }));
  for (const view of views) {
    const members = viewModules(view, modules);
    const first = members[0];
    if (!first) continue;
    const memberKeys = new Set(members.flatMap((m) => m.navItems.map((i) => i.key)));
    const firstKey = first.navItems[0]?.key;
    const home = out.find((g) => g.items.some((i) => i.key === firstKey)) ?? out.find((g) => g.key === first.navGroup) ?? out[0];
    if (!home) continue;
    const entry: NavItem = {
      key: `view:${view.id}`,
      label: view.label,
      path: combinedViewPath(view.id),
      icon: view.icon ?? first.navItems[0]?.icon,
    };
    const at = Math.max(0, home.items.findIndex((i) => i.key === firstKey));
    home.items.splice(at, 0, entry);
    out = out.map((g) => ({ ...g, items: g.items.filter((i) => i === entry || !memberKeys.has(i.key)) }));
  }
  return out.filter((g) => g.items.length > 0);
}

/** The one-click view: Papers and Notes as one Library entry. */
export const LIBRARY_VIEW: CombinedView = { id: "library", label: "Library", modules: ["papers", "vault"] };

/** The views with `view` added at the end, or the same list when its id is there. */
export function withView(views: readonly CombinedView[], view: CombinedView): readonly CombinedView[] {
  return views.some((v) => v.id === view.id) ? views : [...views, view];
}

export function withoutView(views: readonly CombinedView[], id: string): CombinedView[] {
  return views.filter((v) => v.id !== id);
}

/** An id for a view named `label`: its words in lower case, numbered when taken. */
export function newViewId(label: string, views: readonly CombinedView[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "view";
  const taken = new Set(views.map((v) => v.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}
