import { isMermaidFence, renderMermaidBlock } from "./mermaid-render";
import { desktop, type DesktopBridge, type DesktopMenuGroup } from "@/lib/desktop/desktop-bridge";
import { readyCore } from "@/lib/rust-core";
import { relayPath, relayUrl } from "@/lib/parts";
import { errorMessage } from "@weaveforge/core";
import type { HighlightStyle, LanguageDescription, TagStyle } from "@codemirror/language";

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

type Tags = typeof import("@lezer/highlight").tags;

interface FenceKit {
  tags: Tags;
  HighlightStyle: typeof HighlightStyle;
  highlightCode: typeof import("@lezer/highlight").highlightCode;
  find: (name: string) => LanguageDescription | null;
}

let fenceKit: Promise<FenceKit> | null = null;

/* Read-mode fences use the editor's lezer grammars, so there is one
   highlighter, not two. Loaded on the first fence, so a note or paper without
   code never fetches them. */
function loadFenceKit(): Promise<FenceKit> {
  if (!fenceKit) {
    fenceKit = Promise.all([
      import("@codemirror/language"),
      import("@codemirror/language-data"),
      import("@lezer/highlight"),
    ]).then(([{ HighlightStyle, LanguageDescription }, { languages }, { highlightCode, tags }]) => ({
      tags,
      HighlightStyle,
      highlightCode,
      find: (name) => LanguageDescription.matchLanguageName(languages, name),
    }));
    // A failed load is retried on the next fence, not kept as the answer.
    fenceKit.catch(() => {
      fenceKit = null;
    });
  }
  return fenceKit;
}

/** Text and block colours of Shiki's github-light and github-dark, which read-mode fences have always worn. */
const GITHUB_CHROME: Record<ColorMode, { theme: string; background: string; foreground: string }> = {
  light: { theme: "github-light", background: "#fff", foreground: "#24292e" },
  dark: { theme: "github-dark", background: "#24292e", foreground: "#e1e4e8" },
};

/** github-light / github-dark token colours, as `[light, dark]`, on the lezer tags their TextMate scopes cover. */
function githubTagStyles(t: Tags, mode: ColorMode, language: string): TagStyle[] {
  const k = mode === "light" ? 0 : 1;
  const colour = (tag: TagStyle["tag"], pair: [string, string], extra: Omit<TagStyle, "tag"> = {}): TagStyle => ({ tag, color: pair[k], ...extra });
  const fg: [string, string] = ["#24292e", "#e1e4e8"];
  const constant: [string, string] = ["#005cc5", "#79b8ff"];
  const entity: [string, string] = ["#6f42c1", "#b392f0"];
  const tag: [string, string] = ["#22863a", "#85e89d"];
  const keyword: [string, string] = ["#d73a49", "#f97583"];
  const string: [string, string] = ["#032f62", "#9ecbff"];
  const styles = [
    colour([t.comment, t.lineComment, t.blockComment, t.docComment], ["#6a737d", "#6a737d"]),
    // Built-in types (C, C++, Java) and `=>` are storage.type.
    colour([t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier, t.operator, t.standard(t.typeName), t.function(t.punctuation)], keyword),
    colour([t.string, t.special(t.string), t.docString, t.character, t.regexp, t.special(t.brace)], string),
    colour([t.number, t.bool, t.null, t.atom, t.self, t.constant(t.variableName), t.standard(t.variableName), t.escape, t.color], constant),
    colour([t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className, t.namespace, t.macroName, t.attributeName], entity),
    colour(t.tagName, tag),
    colour([t.variableName, t.propertyName, t.derefOperator, t.punctuation, t.bracket], fg),
    colour(t.heading, constant, { fontWeight: "bold" }),
    colour(t.strong, fg, { fontWeight: "bold" }),
    colour(t.emphasis, fg, { fontStyle: "italic" }),
    colour([t.link, t.url], string, { textDecoration: "underline" }),
    colour(t.monospace, constant),
    colour(t.inserted, tag),
    colour([t.deleted, t.invalid], ["#b31d28", "#fdaeb7"]),
  ];
  // Keys are support.type.property-name in JSON and entity.name.tag in YAML.
  if (language === "JSON") styles.push(colour(t.propertyName, constant));
  if (language === "YAML") styles.push(colour([t.propertyName, t.definition(t.propertyName)], tag), colour(t.content, string));
  // Each override below is the scope that grammar gives the token in Shiki.
  if (["CSS", "SCSS", "Sass", "LESS"].includes(language)) styles.push(colour(t.propertyName, constant));
  if (["SCSS", "Sass", "LESS"].includes(language)) styles.push(colour(t.special(t.variableName), ["#e36209", "#ffab70"]), colour(t.definitionOperator, tag));
  if (language === "HTML") styles.push(colour(t.definitionOperator, fg), colour(t.character, constant));
  if (language === "Shell") styles.push(colour(t.attributeName, constant));
  if (["C", "C++"].includes(language)) styles.push(colour(t.processingInstruction, keyword));
  if (language === "diff") styles.push(colour(t.meta, entity));
  if (language === "LaTeX") styles.push(colour([t.tagName, t.special(t.variableName)], constant), colour(t.keyword, string));
  return styles;
}

const fenceStyles = new Map<string, HighlightStyle>();

/** One highlight style per mode and language, its rules added to the page once. */
function fenceStyle(kit: FenceKit, mode: ColorMode, language: string): HighlightStyle {
  const key = `${mode}:${language}`;
  let style = fenceStyles.get(key);
  if (!style) {
    style = kit.HighlightStyle.define(githubTagStyles(kit.tags, mode, language));
    if (typeof document !== "undefined" && style.module) {
      const el = document.createElement("style");
      el.textContent = style.module.getRules();
      document.head.append(el);
    }
    fenceStyles.set(key, style);
  }
  return style;
}

/** Highlight a fenced code block for display / read mode, in github-light or github-dark. */
export async function highlightCodeBlock(code: string, info: string, mode: ColorMode): Promise<string> {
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
      fenceStyle(kit, mode, description.name),
      (chunk, classes) => {
        body += classes ? `<span class="${classes}">${escape(chunk)}</span>` : escape(chunk);
      },
      () => {
        body += "\n";
      },
    );
  }
  const chrome = GITHUB_CHROME[mode];
  const langAttr = raw ? ` data-lang="${escape(raw)}"` : "";
  return `<pre class="shiki ${chrome.theme}" style="background-color:${chrome.background};color:${chrome.foreground}"${langAttr} tabindex="0"><code>${body}</code></pre>`;
}
