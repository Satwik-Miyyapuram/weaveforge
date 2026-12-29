import type { ReactNode } from "react";
import type {
  ModDetailContext,
  ModDetailScreen,
  ModPaletteHit,
  ModSidePanelLocation,
} from "@weaveforge/mod-api";

import type { MenuItem } from "@/components/menu";
import { createRegistry } from "@/lib/contribution-registry";
import type { ThemeConfig } from "@/lib/theme/theme";

/** A command a feature or mod adds to the command palette. */
export interface CommandContribution {
  id: string;
  label: string;
  /** Keys that run it from anywhere, e.g. "Mod+Shift+K" (Mod = Ctrl, or Cmd on a Mac). */
  shortcut?: string;
  /** Keys shown next to it in the palette when another part of the app binds them. */
  hint?: string;
  run: () => void;
}

/** Items a feature or mod adds to the right-click menu of whatever matches `selector`. */
export interface ContextMenuContribution {
  id: string;
  selector: string;
  items: (target: Element) => readonly MenuItem[];
}

/** A button a feature or mod adds to the end of a toolbar ("ink" is the ink bar). */
export interface ToolbarButtonContribution {
  id: string;
  toolbar: string;
  label: string;
  /** One or two characters shown on the button; the label is the tooltip. */
  icon?: string;
  run: () => void;
}

/** A card a feature or mod adds to Home, below the built-in cards. */
export interface HomeCardContribution {
  id: string;
  label: string;
  render: () => ReactNode;
}

/** A tab a feature or mod adds to a right-hand side panel. */
export interface SidePanelContribution {
  id: string;
  where: ModSidePanelLocation;
  label: string;
  render: () => ReactNode;
}

/** A collapsible section a mod adds to a detail view (paper, note, experiment, milestone, report section). */
export interface DetailSectionContribution {
  id: string;
  screen: ModDetailScreen;
  label: string;
  render: (ctx: ModDetailContext) => ReactNode;
}

/** Dynamic command palette provider contributed by a mod. */
export interface PaletteProviderContribution {
  id: string;
  search: (query: string) => ModPaletteHit[] | Promise<ModPaletteHit[]>;
}

/** Live status bar widget contributed by a mod. */
export interface StatusBarItemContribution {
  id: string;
  align: "left" | "right";
  render: () => ReactNode;
}

/** A colour theme a feature or mod adds to Settings → Appearance. */
export interface ThemeContribution {
  id: string;
  label: string;
  config: ThemeConfig;
}

/** Turns a file picked in "Import" into a new note. */
export interface ImporterContribution {
  id: string;
  label: string;
  /** Extensions it reads, e.g. [".bib"]. */
  extensions: readonly string[];
  import: (file: { name: string; text: string }) => Promise<{ title: string; body: string }>;
}

/** Turns a note into a file to save, offered on the note's right-click menu. */
export interface ExporterContribution {
  id: string;
  label: string;
  /** The saved file's extension, e.g. ".html". */
  extension: string;
  export: (note: { title: string; body: string }) => string | Promise<string>;
}

/** A page a mod shows at `/mods?id=<id>`; `mount` fills it and returns its cleanup. */
export interface ModPageContribution {
  id: string;
  label: string;
  mount: (el: HTMLElement) => void | (() => void);
}

export const commandRegistry = createRegistry<CommandContribution>();
export const contextMenuRegistry = createRegistry<ContextMenuContribution>();
export const toolbarButtonRegistry = createRegistry<ToolbarButtonContribution>();
export const homeCardRegistry = createRegistry<HomeCardContribution>();
export const sidePanelRegistry = createRegistry<SidePanelContribution>();
export const themeRegistry = createRegistry<ThemeContribution>();
export const importerRegistry = createRegistry<ImporterContribution>();
export const exporterRegistry = createRegistry<ExporterContribution>();
export const modPageRegistry = createRegistry<ModPageContribution>();
export const detailSectionRegistry = createRegistry<DetailSectionContribution>();
export const paletteProviderRegistry = createRegistry<PaletteProviderContribution>();
export const statusBarItemRegistry = createRegistry<StatusBarItemContribution>();

export function detailSections(
  screen: ModDetailScreen,
  sections: readonly DetailSectionContribution[] = detailSectionRegistry.list(),
): DetailSectionContribution[] {
  return sections.filter((s) => s.screen === screen);
}

/** The first importer that reads `fileName`'s extension. */
export function importerFor(
  fileName: string,
  importers: readonly ImporterContribution[] = importerRegistry.list(),
): ImporterContribution | undefined {
  const name = fileName.toLowerCase();
  return importers.find((i) => i.extensions.some((ext) => name.endsWith(ext.toLowerCase())));
}

export function toolbarButtons(
  toolbar: string,
  buttons: readonly ToolbarButtonContribution[] = toolbarButtonRegistry.list(),
): ToolbarButtonContribution[] {
  return buttons.filter((b) => b.toolbar === toolbar);
}

export function sidePanels(
  where: SidePanelContribution["where"],
  panels: readonly SidePanelContribution[] = sidePanelRegistry.list(),
): SidePanelContribution[] {
  return panels.filter((p) => p.where === where);
}

const THEME_PREFIX = "mod:";

/** Theme picker options for the contributed themes. */
export function themeOptions(themes: readonly ThemeContribution[] = themeRegistry.list()): { value: string; label: string }[] {
  return themes.map((t) => ({ value: `${THEME_PREFIX}${t.id}`, label: t.label }));
}

/** The config behind a picked `mod:` theme value, or undefined for a built-in or a theme no longer there. */
export function contributedTheme(
  value: string,
  themes: readonly ThemeContribution[] = themeRegistry.list(),
): ThemeConfig | undefined {
  if (!value.startsWith(THEME_PREFIX)) return undefined;
  const id = value.slice(THEME_PREFIX.length);
  return themes.find((t) => t.id === id)?.config;
}

/** Whether `event` is exactly the keys in `shortcut` ("Mod+Shift+K", "Alt+F2"). */
export function matchesShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">, shortcut: string): boolean {
  const parts = shortcut.split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop();
  if (!key) return false;
  const want = new Set(parts);
  const mod = event.ctrlKey || event.metaKey;
  return (
    event.key.toLowerCase() === key &&
    mod === want.has("mod") &&
    event.shiftKey === want.has("shift") &&
    event.altKey === want.has("alt")
  );
}

/** The first command whose shortcut `event` matches. */
export function commandForKey(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
  commands: readonly CommandContribution[] = commandRegistry.list(),
): CommandContribution | undefined {
  return commands.find((c) => c.shortcut && matchesShortcut(event, c.shortcut));
}

/** The palette rows for the registered commands, keyed apart from the built-in actions. */
export function paletteCommands(
  commands: readonly CommandContribution[] = commandRegistry.list(),
): { key: string; label: string; shortcut?: string; run: () => void }[] {
  return commands.map((c) => ({ key: `command:${c.id}`, label: c.label, shortcut: c.shortcut ?? c.hint, run: c.run }));
}

/**
 * The contributed items for a right-click on `target`, under one separator.
 * A contribution that throws is left out: one broken mod must not take the
 * whole menu with it.
 */
export function contributedMenuItems(
  target: EventTarget | null | undefined,
  contributions: readonly ContextMenuContribution[] = contextMenuRegistry.list(),
): MenuItem[] {
  if (!target || typeof (target as Element).closest !== "function") return [];
  const element = target as Element;
  const items = contributions.flatMap((c) => {
    if (!element.closest(c.selector)) return [];
    try {
      return [...c.items(element)];
    } catch {
      return [];
    }
  });
  return items.length > 0 ? [{ id: "contributions-separator", label: "", kind: "separator" }, ...items] : [];
}

/** The Notes menu rows for the mod importers; `pick` opens the file picker for one. */
export function importerMenuItems(
  importers: readonly ImporterContribution[],
  pick: (importer: ImporterContribution) => void,
): MenuItem[] {
  return importers.map((i) => ({
    id: `import-${i.id}`,
    label: `Import ${i.label}…`,
    title: i.extensions.join(", "),
    onSelect: () => pick(i),
  }));
}

/** The file picker's `accept` for an importer. */
export function importerAccept(importer: ImporterContribution): string {
  return importer.extensions.join(",");
}

/**
 * A note's "Export as …" rows. `load` reads the full note when picked, as a
 * card holds only a preview; a failing exporter goes to `fail`, not the menu.
 */
export function exporterMenuItems(
  exporters: readonly ExporterContribution[],
  load: () => Promise<{ title: string; body: string }>,
  save: (name: string, text: string) => void,
  fail: (error: unknown) => void,
): MenuItem[] {
  return exporters.map((e) => ({
    id: `export-${e.id}`,
    label: `Export as ${e.label}`,
    onSelect: async () => {
      try {
        const note = await load();
        save(`${note.title}${e.extension}`, await e.export(note));
      } catch (error) {
        fail(error);
      }
    },
  }));
}
