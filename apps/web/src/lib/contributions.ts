import type { MenuItem } from "@/components/menu";
import { createRegistry } from "@/lib/contribution-registry";

/** A command a feature or mod adds to the command palette. */
export interface CommandContribution {
  id: string;
  label: string;
  run: () => void;
}

/** Items a feature or mod adds to the right-click menu of whatever matches `selector`. */
export interface ContextMenuContribution {
  id: string;
  selector: string;
  items: (target: Element) => readonly MenuItem[];
}

export const commandRegistry = createRegistry<CommandContribution>();
export const contextMenuRegistry = createRegistry<ContextMenuContribution>();

/** The palette rows for the registered commands, keyed apart from the built-in actions. */
export function paletteCommands(
  commands: readonly CommandContribution[] = commandRegistry.list(),
): { key: string; label: string; run: () => void }[] {
  return commands.map((c) => ({ key: `command:${c.id}`, label: c.label, run: c.run }));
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
