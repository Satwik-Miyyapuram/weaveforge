import type { CommandContribution } from "@/lib/contributions";

/**
 * The palette's own commands. The shell registers them in the command registry
 * the same way a mod adds one, so built-ins and mods share one path.
 */
export function builtinCommands(deps: {
  dark: boolean;
  /** The bound keys of Keyboard shortcuts, shown in the palette only. */
  shortcutsHint: string;
  newProject: () => void;
  toggleTheme: () => void;
  showShortcuts: () => void;
}): CommandContribution[] {
  return [
    { id: "builtin.new-project", label: "New project", run: deps.newProject },
    { id: "builtin.theme", label: deps.dark ? "Switch to light theme" : "Switch to dark theme", run: deps.toggleTheme },
    { id: "builtin.shortcuts", label: "Keyboard shortcuts", hint: deps.shortcutsHint, run: deps.showShortcuts },
  ];
}
