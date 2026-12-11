import { getAppConfig } from "@/deployment/app-config";
import { isOfflineBuild } from "@/deployment/build-target";
import {
  GENERATED_BUILTIN_MODULES,
  GENERATED_BUILTIN_SHELL_MODULES,
} from "@/deployment/generated-registry";
import { type IntegrationConfig, readIntegrationConfig } from "@/integrations/config";
import { type CombinedView, applyCombinedViews } from "@/lib/combined-views";
import { type ModulePrefs, switchedOnModules } from "@/lib/module-switches";
import type { FeatureModule, NavItem } from "@weaveforge/core";

// --- web-feature-module ---
/** Web app feature module — same as core FeatureModule; routes use static app page.tsx files. */
export type WebFeatureModule = FeatureModule;

// --- registry ---
const BUILTIN_MODULES = GENERATED_BUILTIN_MODULES as readonly FeatureModule[];
const BUILTIN_SHELL_MODULES = GENERATED_BUILTIN_SHELL_MODULES as readonly FeatureModule[];

/** Nav group display metadata — extend when plugins add new groups. */
const NAV_GROUP_META: Record<string, { label: string; icon: string }> = {
  library: { label: "Library", icon: "book" },
  work: { label: "Work", icon: "flask" },
  write: { label: "Write", icon: "doc" },
};

/** Library is what you have, Work is what you do, Write is what you hand in (DA-92). */
const NAV_GROUP_ORDER = ["library", "work", "write"] as const;

function moduleEnabled(mod: FeatureModule, config: IntegrationConfig): boolean {
  const featureAllowlist = getAppConfig().enabledBuiltinFeatureIds;
  if (featureAllowlist && !featureAllowlist.includes(mod.id)) return false;
  if (mod.requiresNetwork && isOfflineBuild()) return false;
  if (mod.desktopOnly && !isOfflineBuild()) return false;
  if (mod.id === "git") {
    return config.gitRead.length > 0;
  }
  return true;
}

export interface ModuleRegistry {
  modules: readonly FeatureModule[];
  shellModules: readonly FeatureModule[];
  allModules: readonly FeatureModule[];
  navItems: NavItem[];
  homeNavItem: NavItem;
  /** Ungrouped destinations, listed under Home and Search. */
  topNavItems: NavItem[];
  navGroups: NavGroup[];
  webModules: readonly WebFeatureModule[];
}

/**
 * Build the feature module registry from deployment config (env + weaveforge.config.ts).
 */
export function buildModuleRegistry(
  config: IntegrationConfig = readIntegrationConfig(),
  prefs: ModulePrefs = { disabled: [] },
  views: readonly CombinedView[] = [],
): ModuleRegistry {
  const pluginModules = getAppConfig().pluginModules;
  const pluginMain = pluginModules.filter((m) => !m.shell);
  const pluginShell = pluginModules.filter((m) => m.shell);
  const builtMain = [...BUILTIN_MODULES, ...pluginMain].filter((m) => moduleEnabled(m, config));
  const builtShell = [...BUILTIN_SHELL_MODULES, ...pluginShell].filter((m) => {
    if (m.requiresNetwork && isOfflineBuild()) return false;
    const allowlist = getAppConfig().enabledBuiltinFeatureIds;
    return !allowlist || pluginShell.includes(m) || allowlist.includes(m.id);
  });
  // The person's switches come last: they pick from what the build ships.
  const switchedOn = new Set(switchedOnModules([...builtMain, ...builtShell], prefs));
  const modules = builtMain.filter((m) => switchedOn.has(m));
  const shellModules = builtShell.filter((m) => switchedOn.has(m));
  const allModules = [...modules, ...shellModules];
  const navItems = modules.flatMap((m) => m.navItems);
  const homeNavItem = modules.find((module) => module.id === "dashboard")?.navItems[0] ?? {
    key: "dashboard",
    label: "Home",
    path: "/dashboard",
    icon: "home",
  };
  const topNavItems = modules
    .filter((m) => !m.navGroup)
    .flatMap((m) => m.navItems)
    .filter((item) => item.key !== homeNavItem.key);
  const navGroups = applyCombinedViews(buildNavGroupsFromModules(modules), views, modules);
  const webModules = [...modules, ...shellModules] as WebFeatureModule[];
  return { modules, shellModules, allModules, navItems, homeNavItem, topNavItems, navGroups, webModules };
}

export interface NavGroup {
  key: string;
  label: string;
  icon: string;
  items: NavItem[];
}

function buildNavGroupsFromModules(modules: readonly FeatureModule[]): NavGroup[] {
  const groupKeys = [
    ...NAV_GROUP_ORDER.filter((key) => modules.some((m) => m.navGroup === key)),
    ...[...new Set(modules.map((m) => m.navGroup).filter(Boolean))].filter(
      (k): k is string => !!k && !NAV_GROUP_ORDER.includes(k as (typeof NAV_GROUP_ORDER)[number]),
    ),
  ];

  return groupKeys
    .map((key) => {
      const meta = NAV_GROUP_META[key] ?? { label: key, icon: "box" };
      const items = modules.filter((m) => m.navGroup === key).flatMap((m) => m.navItems);
      return { key, label: meta.label, icon: meta.icon, items };
    })
    // A group with no nav items is not a section, it is a heading over nothing:
    // a build that disables every member of a group must not draw an empty fold.
    .filter((g) => g.items.length > 0);
}

/** The group whose members include the given path (longest-prefix match). */
export function groupForPath(
  pathname: string | null | undefined,
  groups: NavGroup[] = buildModuleRegistry().navGroups,
): NavGroup | undefined {
  if (!pathname) return undefined;
  return groups.find((g) => g.items.some((it) => pathname.startsWith(it.path)) || activeNavItem(g.items, pathname));
}

/** Mock B's phone strip order; it differs from the sidebar's. Unlisted keys keep their place at the end. */
const PHONE_TAB_ORDER = ["papers", "vault", "wiki", "graph", "reading-lists", "experiments", "plan", "logbook", "git", "supervision"];

/** The views a phone shows of a group: the strip's tabs and the swipe's stops. */
export function phoneItems<T extends { mobile?: boolean; key?: string }>(items: readonly T[]): T[] {
  const rank = (it: T) => {
    const i = PHONE_TAB_ORDER.indexOf(it.key ?? "");
    return i < 0 ? PHONE_TAB_ORDER.length : i;
  };
  return items.filter((it) => it.mobile !== false).sort((a, b) => rank(a) - rank(b));
}

/** The item a path belongs to: exact or deepest `path/` prefix, so /report/overleaf is not also /report. */
export function activeNavItem<T extends { path: string; alsoActiveOn?: readonly string[] }>(
  items: readonly T[],
  pathname: string | null | undefined,
): T | undefined {
  if (!pathname) return undefined;
  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const depth = (it: T) => Math.max(...[it.path, ...(it.alsoActiveOn ?? [])].filter(under).map((p) => p.length), -1);
  return items
    .filter((it) => depth(it) >= 0)
    .sort((a, b) => depth(b) - depth(a))[0];
}
