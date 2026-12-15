import { isMermaidFence, renderMermaidBlock } from "./mermaid-render";
import { desktop, type DesktopBridge, type DesktopMenuGroup } from "@/lib/desktop/desktop-bridge";
import { readyCore } from "@/lib/rust-core";
import { relayPath, relayUrl } from "@/lib/parts";
import { errorMessage } from "@weaveforge/core";
import type { HighlightStyle, LanguageDescription } from "@codemirror/language";

// --- palette-actions ---
/** The documentation site; the shell's Help menu opens the same page. */
export const DOCS_URL = "https://docs.weaveforge.org/";

export interface MenuPaletteAction {
  id: string;
  label: string;
}

/** The palette rows the shell's menu backs; none without a menu (browser, macOS). */
export function menuPaletteActions(groups: readonly DesktopMenuGroup[] | null): MenuPaletteAction[] {
  return readyCore().menuPaletteActions(groups ?? []);
}

export interface SettingsPaletteAction {
  key: string;
  label: string;
  path: string;
}

/**
 * Palette rows that open a desktop-only Settings section: only where the
 * bridge offers what the section sets, so a browser gets neither.
 */
export function settingsPaletteActions(bridge: DesktopBridge | null): SettingsPaletteAction[] {
  return readyCore().settingsPaletteRows(
    !!bridge && typeof bridge.setPlanWidget === "function",
    !!bridge && typeof bridge.inkAvailable === "function",
  );
}

/** Event that opens (or toggles) the keyboard shortcuts sheet, from anywhere. */
export const SHORTCUTS_EVENT = "weaveforge:shortcuts";

export type ShortcutsRequest = "open" | "toggle";

/** Ask the app-wide host to show the shortcuts sheet. */
export function requestShortcuts(how: ShortcutsRequest = "open"): void {
  window.dispatchEvent(new CustomEvent(SHORTCUTS_EVENT, { detail: how }));
}

/** Whether the sheet is open after a request: a toggle flips it, anything else opens it. */
export function nextShortcutsOpen(open: boolean, how: unknown): boolean {
  return readyCore().nextShortcutsOpen(open, typeof how === "string" ? how : undefined);
}

// --- perf-marks ---
/** User Timing measures for the speed baseline (docs/plans/speed-plan.md); off unless localStorage "wf:perf" is "1". */
const on = (() => {
  try {
    return typeof performance !== "undefined" && globalThis.localStorage?.getItem("wf:perf") === "1";
  } catch {
    return false;
  }
})();

/** A start time to hand to `perfEnd`, or null when measuring is off. */
export function perfStart(): number | null {
  return on ? performance.now() : null;
}

export function perfEnd(name: string, start: number | null, detail?: unknown): void {
  if (start === null) return;
  performance.measure(name, { start, end: performance.now(), detail });
}

/** Ends a measure once the frame after the current one has painted. */
export function perfEndAfterPaint(name: string, start: number | null, detail?: unknown): void {
  if (start === null) return;
  requestAnimationFrame(() => setTimeout(() => perfEnd(name, start, detail), 0));
}

let nav: { from: string; start: number } | null = null;

export function perfNavStart(from: string): void {
  const start = perfStart();
  if (start !== null) nav = { from, start };
}

export function perfNavEnd(to: string): void {
  if (!nav || nav.from === to) return;
  perfEndAfterPaint(`nav:${nav.from}->${to}`, nav.start);
  nav = null;
}

// --- project-context ---
/**
 * Mutable holder for the currently-selected project. A single instance is
 * created at the composition root and injected into every project-scoped
 * repository; repositories read `projectId` at query time, so switching project
 * (updating this field) re-scopes all reads/writes without rebuilding anything.
 */
export interface ProjectContext {
  projectId: string | null;
}

// --- recent-targets ---
export type RecentTargetKind = "paper" | "note" | "section";

export interface RecentTarget {
  kind: RecentTargetKind;
  id: string;
  title: string;
  href: string;
  visitedAt: string;
}

const PREFIX = "thesis.jump-recents";
const LIMIT = 15;

function key(projectId: string) {
  return `${PREFIX}.${projectId}`;
}

/** Storage is user-editable: keep only entries the jump list can use. */
function isRecentTarget(value: unknown): value is RecentTarget {
  return readyCore().isRecentTarget(value);
}

export function readRecentTargets(projectId: string | null): RecentTarget[] {
  if (!projectId || typeof localStorage === "undefined") return [];
  try {
    const value = JSON.parse(localStorage.getItem(key(projectId)) ?? "[]");
    return Array.isArray(value) ? value.filter(isRecentTarget).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

export function rememberRecentTarget(
  projectId: string | null,
  target: Omit<RecentTarget, "visitedAt">,
): RecentTarget[] {
  if (!projectId || typeof localStorage === "undefined") return [];
  const next: RecentTarget[] = [
    { ...target, visitedAt: new Date().toISOString() },
    ...readRecentTargets(projectId).filter(
      (item) => !(item.kind === target.kind && item.id === target.id),
    ),
  ].slice(0, LIMIT);
  try {
    localStorage.setItem(key(projectId), JSON.stringify(next));
  } catch {
    // Storage is shared, finite, and sometimes switched off: Safari's private
    // mode throws, and so does a full origin. The read above is already treated
    // as fallible; recording a recent visit is not worth aborting the
    // navigation this is called from — three of its four callers do it inside
    // an effect, where a throw is a blank screen rather than a lost click.
  }
  return next;
}

/**
 * `items` with the recently opened ones moved to the front, in visit order and
 * flagged `recent`. A recent target that no longer matches an item is skipped.
 */
export function pinRecentTargets<T extends { kind: string; id: string }>(
  items: readonly T[],
  recents: readonly { kind: string; id: string }[],
): (T & { recent?: true })[] {
  // Malformed entries are skipped here, as the TS version did, so the wasm call
  // only ever sees well-formed keys.
  return readyCore().pinRecentTargets(
    items.filter((item) => isRecentTarget(item)),
    recents.filter((item) => isRecentTarget(item)),
  );
}

// --- code-highlight ---
export type ColorMode = "light" | "dark";

const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  sh: "bash",
  shell: "bash",
  yml: "yaml",
  md: "markdown",
};

interface FenceKit {
  style: HighlightStyle;
  highlightCode: typeof import("@lezer/highlight").highlightCode;
  find: (name: string) => LanguageDescription | null;
}

let fenceKit: Promise<FenceKit> | null = null;

/* Read-mode fences use the editor's own lezer grammars and tag styles, so a
   block looks the same in both and there is one highlighter, not two. Loaded
   on the first fence, so a note or paper without code never fetches them. */
function loadFenceKit(): Promise<FenceKit> {
  if (!fenceKit) {
    fenceKit = Promise.all([
      import("@codemirror/language"),
      import("@codemirror/language-data"),
      import("@lezer/highlight"),
      import("@/lib/theme/codemirror-theme"),
    ]).then(([{ HighlightStyle, LanguageDescription }, { languages }, { highlightCode }, { markdownSyntaxOverlay }]) => {
      const style = HighlightStyle.define(markdownSyntaxOverlay);
      if (typeof document !== "undefined" && style.module) {
        const el = document.createElement("style");
        el.textContent = style.module.getRules();
        document.head.append(el);
      }
      return { style, highlightCode, find: (name) => LanguageDescription.matchLanguageName(languages, name) };
    });
    // A failed load is retried on the next fence, not kept as the answer.
    fenceKit.catch(() => {
      fenceKit = null;
    });
  }
  return fenceKit;
}

/** Highlight a fenced code block for display / read mode. */
export async function highlightCodeBlock(code: string, info: string): Promise<string> {
  if (isMermaidFence(info)) return renderMermaidBlock(code);
  const kit = await loadFenceKit();
  const escape = (text: string) => readyCore().escapeHtml(text);
  const raw = info.trim().split(/\s+/)[0] ?? "";
  const key = raw.toLowerCase();
  const description = kit.find(key ? (LANG_ALIASES[key] ?? key) : "markdown");
  const text = code.replace(/\n$/, "");
  let body = escape(text);
  if (description) {
    const { language } = await description.load();
    body = "";
    kit.highlightCode(
      text,
      language.parser.parse(text),
      kit.style,
      (chunk, classes) => {
        body += classes ? `<span class="${classes}">${escape(chunk)}</span>` : escape(chunk);
      },
      () => {
        body += "\n";
      },
    );
  }
  const langAttr = raw ? ` data-lang="${escape(raw)}"` : "";
  return `<pre class="shiki"${langAttr} tabindex="0"><code>${body}</code></pre>`;
}
