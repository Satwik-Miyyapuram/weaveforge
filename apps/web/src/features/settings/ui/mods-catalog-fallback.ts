import type { ModPermission } from "@weaveforge/mod-api";

export interface RegistryModEntry {
  id: string;
  name: string;
  author?: string;
  repo: string;
  version: string;
  minAppVersion?: string;
  format?: "weaveforge" | "obsidian";
  downloads?: number;
  description?: string;
  categories?: string[];
  permissions: ModPermission[];
  verified?: boolean;
}

/**
 * Fallback catalog used when `https://mods.weaveforge.org/index.json` cannot
 * be reached (offline or before DNS/OCI deploy). Every entry links straight
 * to its author's GitHub repository and installs directly from GitHub.
 */
export const FALLBACK_MOD_CATALOG: readonly RegistryModEntry[] = [
  {
    id: "recent-files-obsidian",
    name: "Recent Files",
    author: "Tony Grosinger",
    repo: "tgrosinger/recent-files-obsidian",
    version: "1.7.10",
    format: "obsidian",
    downloads: 900000,
    description: "Display a list of recently opened files for quick jumping back to active notes.",
    categories: ["Obsidian", "Navigation"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "obsidian-outliner",
    name: "Outliner",
    author: "Viacheslav Slinko",
    repo: "vslinko/obsidian-outliner",
    version: "2026.12.0",
    format: "obsidian",
    downloads: 1300000,
    description: "Work with bullet lists like in Workflowy or Roam Research — move, fold, and indent effortlessly.",
    categories: ["Obsidian", "Writing"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "obsidian-homepage",
    name: "Homepage",
    author: "novov",
    repo: "mirnovov/obsidian-homepage",
    version: "4.6.1",
    format: "obsidian",
    downloads: 1100000,
    description: "Open a specified note, canvas, or workspace automatically as your personal homepage.",
    categories: ["Obsidian", "Workspace"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "obsidian-tasks-plugin",
    name: "Tasks",
    author: "Clare Macrae & Ilyas Landikov",
    repo: "obsidian-tasks-group/obsidian-tasks",
    version: "7.23.0",
    format: "obsidian",
    downloads: 3400000,
    description: "Track tasks across your entire vault with due dates, recurring tasks, and query filters.",
    categories: ["Obsidian", "Tasks"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "calendar",
    name: "Calendar",
    author: "Liam Cain",
    repo: "liamcain/obsidian-calendar-plugin",
    version: "1.5.10",
    format: "obsidian",
    downloads: 3100000,
    description: "Simple calendar view for navigating and creating daily research notes.",
    categories: ["Obsidian", "Planning"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "quickadd",
    name: "QuickAdd",
    author: "Christian B. B. Houmann",
    repo: "chhoumann/quickadd",
    version: "2.15.0",
    format: "obsidian",
    downloads: 1600000,
    description: "Quickly capture notes, templates, and macros into your workspace with one command.",
    categories: ["Obsidian", "Automation"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "obsidian-linter",
    name: "Linter",
    author: "Victor Tao",
    repo: "platers/obsidian-linter",
    version: "1.30.0",
    format: "obsidian",
    downloads: 1000000,
    description: "Formats and styles Markdown notes with configurable rules for headings, YAML, and spacing.",
    categories: ["Obsidian", "Writing"],
    permissions: ["workspace:read", "workspace:write"],
  },
  {
    id: "obsidian-style-settings",
    name: "Style Settings",
    author: "mgmeyers",
    repo: "community-archive/obsidian-style-settings",
    version: "1.0.9",
    format: "obsidian",
    downloads: 2900000,
    description: "Dynamic user interface for adjusting CSS snippet and theme variables.",
    categories: ["Obsidian", "Themes"],
    permissions: ["workspace:read", "workspace:write"],
  },
];
