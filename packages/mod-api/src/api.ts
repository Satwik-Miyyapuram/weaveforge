import type { AiToolName } from "@weaveforge/core";
import type { ModPermission } from "./manifest.js";

/** Removes whatever a register call added. */
export type Disposer = () => void;

/** Fills `el`; the function it returns, if any, cleans up when `el` goes away. */
export type Mount<Ctx = void> = (el: HTMLElement, ctx: Ctx) => void | (() => void);

export interface ModCommand {
  id: string;
  label: string;
  /** Keys that run it from anywhere, e.g. "Mod+Shift+K" (Mod = Ctrl, or Cmd on a Mac). */
  shortcut?: string;
  run: () => void;
}

export interface ModMenuItem {
  id: string;
  label: string;
  onSelect?: () => void;
}

export interface ModContextMenu {
  id: string;
  /** CSS selector of what the right-click must land on, e.g. ".note-row". */
  selector: string;
  items: (target: Element) => readonly ModMenuItem[];
}

export interface ModToolbarButton {
  id: string;
  /** Which toolbar: "ink" is the ink bar. */
  toolbar: string;
  label: string;
  /** One or two characters on the button; the label is its tooltip. */
  icon?: string;
  run: () => void;
}

export interface ModHomeCard {
  id: string;
  label: string;
  mount: Mount;
}

export interface ModSidePanel {
  id: string;
  where: "reader" | "notes";
  label: string;
  mount: Mount;
}

/** A page at `/mods?id=<mod id>:<page id>`. */
export interface ModPage {
  id: string;
  label: string;
  mount: Mount;
}

/** What a file view gets: the file, and a way to write it back. */
export interface ModFileViewContext {
  path: string;
  text: string;
  save(text: string): Promise<void>;
}

/** Opens files of one extension in a pane, e.g. `.kanban`. */
export interface ModFileView {
  extension: string;
  label: string;
  mount: Mount<ModFileViewContext>;
}

/** Turns a picked file into a new note. */
export interface ModImporter {
  id: string;
  label: string;
  extensions: readonly string[];
  import(file: { name: string; text: string }): Promise<{ title: string; body: string }>;
}

/** Turns a note into a file to save, from the note's right-click menu. */
export interface ModExporter {
  id: string;
  label: string;
  extension: string;
  export(note: { title: string; body: string }): string | Promise<string>;
}

/** Draws fenced code blocks of one language (```language) in rendered markdown. */
export interface ModCodeBlock {
  language: string;
  render(el: HTMLElement, source: string): void | (() => void);
}

/**
 * What a mod gets in `onload`. Workspace reads and writes go through the same
 * tool layer the MCP plugin uses, so a mod can do what the MCP plugin can and
 * no logic is written twice. Writes are suggestions the user approves.
 *
 * Every register call returns a disposer; whatever is still registered when
 * the mod stops is removed for it.
 */
export interface ModApi {
  /** The mod's id, from its manifest. */
  id: string;
  /** Calls an MCP tool by name; rejects when the mod lacks its permission. */
  tools: {
    call(name: AiToolName, input: Record<string, unknown>): Promise<unknown>;
  };
  ui: {
    registerCommand(command: ModCommand): Disposer;
    registerContextMenu(menu: ModContextMenu): Disposer;
    registerToolbarButton(button: ModToolbarButton): Disposer;
    registerHomeCard(card: ModHomeCard): Disposer;
    registerSidePanel(panel: ModSidePanel): Disposer;
    registerPage(page: ModPage): Disposer;
  };
  files: {
    registerView(view: ModFileView): Disposer;
    registerImporter(importer: ModImporter): Disposer;
    registerExporter(exporter: ModExporter): Disposer;
  };
  markdown: {
    registerCodeBlock(block: ModCodeBlock): Disposer;
  };
  /** The mod's own settings, namespaced under its id in the workspace settings.json. */
  settings: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
}

/** The permission a tool call needs: suggestions write, everything else reads. */
export function toolPermission(name: AiToolName): ModPermission {
  return name.startsWith("suggest_") ? "files:write" : "files:read";
}
