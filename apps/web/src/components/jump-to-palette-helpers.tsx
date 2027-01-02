"use client";

import type { ReactNode } from "react";
import type { SearchExcerpt } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { readStoredJson, writeStoredJson } from "@/lib/safe-storage";
import type { RecentTargetKind } from "@/lib/parts-2";
import type { CiteCompletion, CiteLinkCatalog } from "@/lib/hooks/use-cite-links";
import type { HitSort, PaletteGroup, PaletteKey, PdfIndexSource } from "@weaveforge/wasm";
import { searchPdfPassages } from "@/features/search/application/pdf-page-search";
import { Button } from "./button";
import { Chip, RowButton } from "./controls";

/** Search-hit order: Rust gives the indices; the rows stay the component's own. */
export function sortHits<T extends { title: string; updatedAt?: string }>(rows: readonly T[], order: HitSort): T[] {
  const keys = rows.map(({ title, updatedAt }) => ({ title, updatedAt }));
  return readyCore().sortHitOrder(keys, order).map((i) => rows[i]!);
}

/** Command rows: every one for an empty query, else the page rule (Rust). */
export function commandMatches<T extends { label: string }>(rows: readonly T[], query: string): T[] {
  return readyCore().commandMatchIndices(rows.map((r) => r.label), query).map((i) => rows[i]!);
}

/** Pages whose name holds the query, names that start with it first (Rust). */
export function matchingPages<T extends { label: string }>(pages: readonly T[], query: string): T[] {
  return readyCore().matchingPageIndices(pages.map((p) => p.label), query).map((i) => pages[i]!);
}

/** Rows under their headings, in display order (Rust). */
export function groupPaletteRows<T extends { group: PaletteGroup }>(
  rows: readonly T[],
): { label: PaletteGroup; rows: T[] }[] {
  return readyCore()
    .groupPaletteRows(rows.map((r) => r.group))
    .map(({ label, rows: at }) => ({ label, rows: at.map((i) => rows[i]!) }));
}

/** A key event as the Rust key rules read it. */
export function chordOf(e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">): PaletteKey {
  return { key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey };
}

export type PaletteSort = HitSort | "type";

/** The sort chips' labels (UI copy). */
export const HIT_SORTS: readonly { value: PaletteSort; label: string }[] = [
  { value: "relevance", label: "Best match" },
  { value: "newest", label: "Newest" },
  { value: "title", label: "A–Z" },
  { value: "type", label: "By type" },
];

/** The three palette tabs in cycle order. */
export const PALETTE_MODES = ["search", "literature", "commands"] as const;
export type ActivePaletteMode = (typeof PALETTE_MODES)[number];

/** Global chord for jumping straight to Literature search (⌘⇧L / Ctrl+Shift+L). */
export function isLiteratureChord(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">,
): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "l";
}

/** The footer's basic key chips (one clean line; full list lives under Ctrl+/). */
export function paletteKeys(): { keys: string[]; label: string }[] {
  return [
    { keys: ["↑", "↓"], label: "move" },
    { keys: ["Tab"], label: "switch" },
    { keys: ["Enter"], label: "open" },
    { keys: ["Esc"], label: "close" },
  ];
}

/** Kinds recorded as recent targets when opened. */
export const RECENT_KINDS = ["paper", "note", "section"] as const satisfies readonly RecentTargetKind[];

/**
 * Kinds the palette shows. PDF pages and highlights are locations inside a
 * paper rather than entities of their own, which is why they are listed here
 * but never recorded as recent targets.
 */
export const PALETTE_KINDS = [...RECENT_KINDS, "pdf", "annotation"] as const;

export function isInDocument(kind: JumpItem["kind"]): kind is "pdf" | "annotation" {
  return kind === "pdf" || kind === "annotation";
}

export type JumpItem = CiteCompletion & {
  id: string;
  kind: RecentTargetKind | "pdf" | "annotation";
  href: string;
  recent?: boolean;
  excerpt?: SearchExcerpt;
  /** ISO time the hit last changed, for the "Newest" sort and the preview. */
  updatedAt?: string;
};

/** One palette row: a search hit, a page or an action, under its heading. */
export interface Entry {
  group: PaletteGroup;
  key: string;
  label: string;
  meta?: string;
  excerpt?: SearchExcerpt;
  updatedAt?: string;
  /** The command's own shortcut, shown at the row's end. */
  hint?: string;
  run: () => void;
}

/** The highlighted row in full: name, kind, last change and the whole snippet. */
export function JumpPreview({ entry }: { entry: Entry }) {
  const changed = entry.updatedAt ? new Date(entry.updatedAt) : null;
  return (
    <aside className="jump-to-preview" aria-label="Preview" aria-live="polite">
      <strong>{entry.label}</strong>
      {entry.meta && <div className="jump-to-meta">{entry.meta}</div>}
      {changed && !Number.isNaN(changed.getTime()) && (
        <div className="jump-to-meta">Changed {changed.toLocaleString()}</div>
      )}
      {entry.excerpt?.text && (
        <p>
          {readyCore().excerptSegments(entry.excerpt).map((segment, index) =>
            segment.highlighted ? <mark key={index}>{segment.text}</mark> : <span key={index}>{segment.text}</span>,
          )}
        </p>
      )}
    </aside>
  );
}

export const HIT_GROUP: Record<JumpItem["kind"], PaletteGroup> = {
  paper: "Papers",
  note: "Notes",
  section: "Report sections",
  pdf: "Papers",
  annotation: "Papers",
};

/** Format matched PDF/highlight pages concisely (e.g. "p. 3, 6" or "p. 3, 6, 9 +2"). */
export function formatMatchedPages(pages: readonly number[]): string {
  const uniq = Array.from(new Set(pages)).sort((a, b) => a - b);
  if (uniq.length === 0) return "";
  if (uniq.length <= 3) return `p. ${uniq.join(", ")}`;
  return `p. ${uniq.slice(0, 3).join(", ")} +${uniq.length - 3}`;
}

const HISTORY_KEY = "thesis.search.history";

export function readHistory(): string[] {
  return readyCore().normalizeSearchHistory(readStoredJson<unknown>(HISTORY_KEY, []));
}

/** Storage disabled or full: history is a convenience, not state. */
export function writeHistory(history: readonly string[]): void {
  writeStoredJson(HISTORY_KEY, history);
}

/** Strip punctuation/hyphens into spaces, lowercased. */
function normWords(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Strip all non-alphanumerics, lowercased (so "COCO-Bench" matches "CoCoBench"). */
function normCompact(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Direct title/label matches from the live catalog (`items`), scored so exact
 * phrase, hyphen-insensitive ("COCO-Bench" ↔ "CoCoBench"), and all-token title
 * matches always rank ahead of fuzzy or body-only search-index hits.
 */
export function rankTitleMatches(items: readonly JumpItem[], query: string): JumpItem[] {
  const lower = query.trim().toLowerCase();
  const words = normWords(query);
  const compact = normCompact(query);
  if (!lower || !compact) return [];
  const tokens = words.split(/\s+/).filter((t) => t.length >= 2);
  const scored: { item: JumpItem; score: number }[] = [];
  for (const item of items) {
    const title = item.title.toLowerCase();
    const label = item.label.toLowerCase();
    const titleWords = normWords(item.title);
    const labelWords = normWords(item.label);
    const titleCompact = normCompact(item.title);
    const labelCompact = normCompact(item.label);
    let score = 0;
    if (title.startsWith(lower) || titleCompact.startsWith(compact)) score = 110;
    else if (title.includes(lower) || titleWords.includes(words)) score = 95;
    else if (compact.length >= 3 && titleCompact.includes(compact)) score = 90;
    else if (label.includes(lower) || labelWords.includes(words) || (compact.length >= 3 && labelCompact.includes(compact))) score = 80;
    else if (tokens.length > 0) {
      let matched = 0;
      for (const tok of tokens) {
        if (titleWords.includes(tok) || titleCompact.includes(tok) || labelWords.includes(tok) || labelCompact.includes(tok)) {
          matched += 1;
        }
      }
      if (matched === tokens.length) score = 65;
      else if (tokens.length >= 2 && matched >= Math.ceil(tokens.length * 0.6)) {
        score = 30 + Math.round((matched / tokens.length) * 20);
      }
    }
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title));
  return scored.slice(0, 20).map((s) => s.item);
}

/**
 * Case- and punctuation-insensitive highlight inside a row title so searching
 * "COCO-Bench" highlights "CoCoBench" directly in the title.
 */
export function renderHighlightedTitle(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const compact = normCompact(q);
  const ranges: [number, number][] = [];

  if (compact.length >= 2) {
    const chars: { ch: string; idx: number }[] = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (/[a-z0-9]/i.test(ch)) chars.push({ ch: ch.toLowerCase(), idx: i });
    }
    const flatText = chars.map((c) => c.ch).join("");
    let pos = 0;
    while (pos < flatText.length) {
      const hit = flatText.indexOf(compact, pos);
      if (hit < 0) break;
      ranges.push([chars[hit]!.idx, chars[hit + compact.length - 1]!.idx + 1]);
      pos = hit + compact.length;
    }
  }

  if (ranges.length === 0) {
    const tokens = Array.from(new Set(normWords(q).split(/\s+/).filter((t) => t.length >= 2)));
    if (tokens.length > 0) {
      const lower = text.toLowerCase();
      for (const tok of tokens) {
        let pos = 0;
        while (pos < lower.length) {
          const hit = lower.indexOf(tok, pos);
          if (hit < 0) break;
          ranges.push([hit, hit + tok.length]);
          pos = hit + tok.length;
        }
      }
    }
  }

  if (ranges.length === 0) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && r[0] <= prev[1]) prev[1] = Math.max(prev[1], r[1]);
    else merged.push([r[0], r[1]]);
  }

  const out: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < merged.length; i++) {
    const [start, end] = merged[i]!;
    if (start > cursor) out.push(<span key={`t${i}`}>{text.slice(cursor, start)}</span>);
    out.push(<mark key={`m${i}`}>{text.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < text.length) out.push(<span key="tail">{text.slice(cursor)}</span>);
  return out;
}

/** Recent search chips shown when the search input is empty. */
export function JumpToHistory({
  history,
  onPick,
  onRemove,
}: {
  history: readonly string[];
  onPick: (entry: string) => void;
  onRemove: (entry: string) => void;
}) {
  return (
    <ul className="jump-to-history" aria-label="Recent searches">
      <li className="jump-to-meta" style={{ alignSelf: "center" }} aria-hidden="true">
        Recent searches:
      </li>
      {history.slice(0, 6).map((entry) => (
        <li key={entry}>
          <Chip
            onClick={() => onPick(entry)}
            onRemove={() => onRemove(entry)}
            removeLabel={`Remove “${entry}” from recent searches`}
          >
            {entry}
          </Chip>
        </li>
      ))}
    </ul>
  );
}

/** Inline action row to pivot the current search query into live literature search. */
export function JumpToDiscoverRow({
  query,
  selected,
  onOpen,
}: {
  query: string;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <div className="jump-to-discover" role="option" aria-selected={selected}>
      <RowButton current={selected} onClick={onOpen}>
        <div className="jump-to-row-body">
          <div className="jump-to-row-head">
            <span className="jump-to-row-title">Search literature for “{query}”</span>
            <span className="jump-to-meta">OpenAlex · Semantic Scholar · arXiv</span>
          </div>
        </div>
      </RowButton>
    </div>
  );
}

/** Builds Ctrl+K passage entries from extracted PDF page text. */
export function buildPdfPassageRows(
  pdfSources: readonly PdfIndexSource[],
  query: string,
  items: readonly JumpItem[],
  onOpen: (href: string) => void,
): Entry[] {
  if (query.trim().length < 2 || pdfSources.length === 0) return [];
  const paperTitles = new Map(items.filter((i) => i.kind === "paper").map((i) => [i.id, i.title] as const));
  return searchPdfPassages(pdfSources, query, paperTitles, 6).map((hit) => ({
    group: "Papers" as const,
    key: `pdf-page:${hit.paperId}:${hit.page}`,
    label: `${hit.paperTitle} (p. ${hit.page})`,
    meta: hit.snippet,
    run: () => onOpen(hit.href),
  }));
}

/** Converts a loaded cite-link catalog into flat palette jump items. */
export function buildCatalogJumpItems(catalog: CiteLinkCatalog): JumpItem[] {
  const completionByTitle = new Map(catalog.completions.map((item) => [item.title, item]));
  return [
    ...catalog.papers.map((item) => ({
      ...(completionByTitle.get(item.title) ?? { title: item.title, label: item.title }),
      id: item.id,
      kind: "paper" as const,
      href: `/papers?paper=${encodeURIComponent(item.id)}`,
    })),
    ...catalog.notes.map((item) => ({
      title: item.title,
      label: item.title,
      detail: "note",
      id: item.id,
      kind: "note" as const,
      href: `/notes?page=${encodeURIComponent(item.id)}`,
    })),
    ...catalog.sections.map((item) => ({
      title: item.title,
      label: item.title,
      detail: "section",
      id: item.id,
      kind: "section" as const,
      href: `/report?section=${encodeURIComponent(item.id)}`,
    })),
  ];
}

/** Single-line key legend and Shortcuts modal trigger at the bottom of the palette. */
export function JumpToFooter({ mac, onShortcuts }: { mac: boolean; onShortcuts: () => void }) {
  return (
    <div className="muted jump-to-meta jump-to-keys">
      {paletteKeys().map((hint) => (
        <span key={hint.label}>
          {hint.keys.map((key) => (
            <kbd key={key}>{key}</kbd>
          ))}{" "}
          {hint.label}
        </span>
      ))}
      <span className="jump-to-keys-shortcuts">
        <Button variant="ghost" size="sm" onClick={onShortcuts}>
          <kbd>{readyCore().shortcutLabel("⌘/", mac)}</kbd> Shortcuts
        </Button>
      </span>
    </div>
  );
}
