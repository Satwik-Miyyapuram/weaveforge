"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PaperSummary, SearchExcerpt, SearchHit } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { readStoredJson, writeStoredJson } from "@/lib/safe-storage";
import { DOCS_URL, type MenuPaletteAction, menuPaletteActions, pinRecentTargets, readRecentTargets, type RecentTargetKind, rememberRecentTarget, requestShortcuts, settingsPaletteActions } from "@/lib/parts-2";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/modal";
import { loadCiteLinkCatalog, type CiteCompletion } from "@/lib/hooks/use-cite-links";
import { getContainer } from "@/bootstrap";
import { useHybridSearchIndex } from "@/lib/hooks/use-search-index";
import { createNoteFromQuery, goToRoute, isMacPlatform } from "@/lib/parts";
import { FormError } from "@/components/form-error";
import { JumpToCreateRow } from "@/components/jump-to-create-row";
import { AskLibraryRow } from "@/components/ask-library-row";
import { PaperDiscoverResults } from "@/features/papers/ui/paper-discover-panel";
import { useModuleRegistry } from "@/lib/hooks/parts";
import { builtinCommands } from "@/lib/builtin-commands";
import { commandRegistry, paletteCommands, paletteProviderRegistry } from "@/lib/contributions";
import type { ModPaletteHit } from "@weaveforge/mod-api";
import { useTheme } from "@/lib/hooks/use-theme";
import { desktop } from "@/lib/desktop/desktop-bridge";
import type { HitSort, PaletteGroup, PaletteKey } from "@weaveforge/wasm";
import { showNewProject, useProject } from "@/features/projects";
import { Button, CloseButton } from "./button";
import { Chip, RowButton } from "./controls";
import { OverlayScrollbar } from "./overlay-scrollbar";
import { ViewSwitch } from "./view-switch";
import { OPEN_SEARCH_EVENT, takePendingOpen } from "./open-search-palette";

/** Search-hit order: Rust gives the indices; the rows stay the component's own. */
function sortHits<T extends { title: string; updatedAt?: string }>(rows: readonly T[], order: HitSort): T[] {
  const keys = rows.map(({ title, updatedAt }) => ({ title, updatedAt }));
  return readyCore().sortHitOrder(keys, order).map((i) => rows[i]!);
}

/** Command rows: every one for an empty query, else the page rule (Rust). */
function commandMatches<T extends { label: string }>(rows: readonly T[], query: string): T[] {
  return readyCore().commandMatchIndices(rows.map((r) => r.label), query).map((i) => rows[i]!);
}

/** Pages whose name holds the query, names that start with it first (Rust). */
function matchingPages<T extends { label: string }>(pages: readonly T[], query: string): T[] {
  return readyCore().matchingPageIndices(pages.map((p) => p.label), query).map((i) => pages[i]!);
}

/** Rows under their headings, in display order (Rust). */
function groupPaletteRows<T extends { group: PaletteGroup }>(
  rows: readonly T[],
): { label: PaletteGroup; rows: T[] }[] {
  return readyCore()
    .groupPaletteRows(rows.map((r) => r.group))
    .map(({ label, rows: at }) => ({ label, rows: at.map((i) => rows[i]!) }));
}

/** A key event as the Rust key rules read it. */
function chordOf(e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">): PaletteKey {
  return { key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey };
}

type PaletteSort = HitSort | "type";

/** The sort chips' labels (UI copy). */
const HIT_SORTS: readonly { value: PaletteSort; label: string }[] = [
  { value: "relevance", label: "Best match" },
  { value: "newest", label: "Newest" },
  { value: "title", label: "A–Z" },
  { value: "type", label: "By type" },
];

/** The three palette tabs in cycle order. */
const PALETTE_MODES = ["search", "literature", "commands"] as const;
type ActivePaletteMode = (typeof PALETTE_MODES)[number];

/** Global chord for jumping straight to Literature search (⌘⇧L / Ctrl+Shift+L). */
function isLiteratureChord(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">,
): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "l";
}

/** The footer's basic key chips (one clean line; full list lives under Ctrl+/). */
function paletteKeys(): { keys: string[]; label: string }[] {
  return [
    { keys: ["↑", "↓"], label: "move" },
    { keys: ["Tab"], label: "switch" },
    { keys: ["Enter"], label: "open" },
    { keys: ["Esc"], label: "close" },
  ];
}
/** Kinds recorded as recent targets when opened. */
const RECENT_KINDS = ["paper", "note", "section"] as const satisfies readonly RecentTargetKind[];

/**
 * Kinds the palette shows. PDF pages and highlights are locations inside a
 * paper rather than entities of their own, which is why they are listed here
 * but never recorded as recent targets.
 */
const PALETTE_KINDS = [...RECENT_KINDS, "pdf", "annotation"] as const;

/**
 * Hits that point into a document rather than at one.
 *
 * A type predicate rather than a `Set.has` so what remains narrows to a
 * `RecentTargetKind` — the recent-targets list only accepts entity kinds, and
 * the compiler should be the thing enforcing that.
 */
function isInDocument(kind: JumpItem["kind"]): kind is "pdf" | "annotation" {
  return kind === "pdf" || kind === "annotation";
}

type JumpItem = CiteCompletion & {
  id: string;
  kind: RecentTargetKind | "pdf" | "annotation";
  href: string;
  recent?: boolean;
  excerpt?: SearchExcerpt;
  /** ISO time the hit last changed, for the "Newest" sort and the preview. */
  updatedAt?: string;
};

/** One palette row: a search hit, a page or an action, under its heading. */
interface Entry {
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
function JumpPreview({ entry }: { entry: Entry }) {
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

const HIT_GROUP: Record<JumpItem["kind"], PaletteGroup> = {
  paper: "Papers",
  note: "Notes",
  section: "Report sections",
  pdf: "Papers",
  annotation: "Papers",
};

/** Format matched PDF/highlight pages concisely (e.g. "p. 3, 6" or "p. 3, 6, 9 +2"). */
function formatMatchedPages(pages: readonly number[]): string {
  const uniq = Array.from(new Set(pages)).sort((a, b) => a - b);
  if (uniq.length === 0) return "";
  if (uniq.length <= 3) return `p. ${uniq.join(", ")}`;
  return `p. ${uniq.slice(0, 3).join(", ")} +${uniq.length - 3}`;
}

const HISTORY_KEY = "thesis.search.history";

function readHistory(): string[] {
  return readyCore().normalizeSearchHistory(readStoredJson<unknown>(HISTORY_KEY, []));
}

/** Storage disabled or full: history is a convenience, not state. */
function writeHistory(history: readonly string[]): void {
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
function rankTitleMatches(items: readonly JumpItem[], query: string): JumpItem[] {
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
function renderHighlightedTitle(text: string, query: string): ReactNode {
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

/**
 * Ctrl/Cmd+K jump palette across papers, notes, report sections, pages and a
 * few actions, under group headings (DA-99).
 */
export function JumpToPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<ActivePaletteMode>("search");
  const [items, setItems] = useState<JumpItem[]>([]);
  const [libraryPapers, setLibraryPapers] = useState<PaperSummary[]>([]);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const literatureRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const openRef = useRef(false);
  openRef.current = open;
  const [sort, setSort] = useState<PaletteSort>("relevance");
  const [preview, setPreview] = useState(false);
  // Warmed on open, not on mount: the palette is in the shell of every screen.
  //
  // The hybrid variant, so a query can reach the semantic arm when the reader has
  // turned it on. `useHybridSearchIndex` returns the plain keyword function for
  // the per-keystroke path *and* an async one that fuses in the encoder's nearest
  // passages; `searchHybrid` degrades to the keyword ranking on its own when no
  // encoder is attached, so nothing changes for anyone who has not opted in.
  const { search: searchIndex, searchHybrid, ready: indexReady } = useHybridSearchIndex(open);
  const [history, setHistory] = useState<string[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);
  const registry = useModuleRegistry();
  const { setProject } = useProject();
  const theme = useTheme();
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMacPlatform()), []);
  // The shell menu's workspace, docs and update entries; none in a browser.
  const [menuActions, setMenuActions] = useState<MenuPaletteAction[]>([]);
  const commands = useSyncExternalStore(commandRegistry.subscribe, commandRegistry.list, commandRegistry.list);
  const paletteProviders = useSyncExternalStore(
    paletteProviderRegistry.subscribe,
    paletteProviderRegistry.list,
    paletteProviderRegistry.list,
  );
  const [modPaletteHits, setModPaletteHits] = useState<ModPaletteHit[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (!open || mode !== "search" || q.length < 2 || paletteProviders.length === 0) {
      setModPaletteHits([]);
      return;
    }
    let live = true;
    void Promise.all(
      paletteProviders.map(async (p) => {
        try {
          return await p.search(q);
        } catch {
          return [];
        }
      }),
    ).then((groups) => {
      if (live) setModPaletteHits(groups.flat());
    });
    return () => {
      live = false;
    };
  }, [open, mode, query, paletteProviders]);
  // The palette's own commands go in through the registry, like a mod's.
  useEffect(() => {
    const disposers = builtinCommands({
      dark: theme.dark,
      shortcutsHint: readyCore().shortcutLabel(readyCore().shortcutTable()["show-shortcuts"] ?? "", mac),
      newProject: () => showNewProject(setProject),
      toggleTheme: theme.toggle,
      showShortcuts: () => requestShortcuts(),
    }).map((c) => commandRegistry.register(c));
    return () => disposers.forEach((dispose) => dispose());
  }, [theme.dark, theme.toggle, setProject, mac]);
  const saveHistory = useCallback((next: string[]) => {
    setHistory(next);
    writeHistory(next);
  }, []);

  const reload = useCallback(async () => {
    const catalog = await loadCiteLinkCatalog();
    const completionByTitle = new Map(catalog.completions.map((item) => [item.title, item]));
    const all: JumpItem[] = [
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
    const projectId = getContainer().projects.context.projectId;
    setItems(pinRecentTargets(all, readRecentTargets(projectId)));
    void getContainer().papers.loadScreenData().then((d) => setLibraryPapers(d.papers)).catch(() => undefined);
  }, []);

  const openPalette = useCallback((next: ActivePaletteMode = "search") => {
    if (openRef.current) {
      // Already open: switch tabs without wiping what the user typed.
      setMode(next);
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    setMode(next);
    setOpen(true);
    setQuery("");
    setCreateError(null);
    setActive(0);
    setSort("relevance");
    setPreview(false);
    setHistory(readHistory());
    void reload();
    // Read on each open: the workspace entries change with the folder.
    void desktop()
      ?.menuModel?.()
      .then((groups) => setMenuActions(menuPaletteActions(groups)))
      .catch(() => setMenuActions([]));
  }, [reload]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // In a document `⌘K` inserts a link; the editor has handled it already.
      if (e.defaultPrevented) return;
      // `⌘⇧P` lists commands, `⌘⇧L` searches literature, `⌘K`/`⌘⇧F` searches workspace.
      const next: ActivePaletteMode | null =
        readyCore().paletteModeFor(chordOf(e)) ?? (isLiteratureChord(e) ? "literature" : null);
      if (next) {
        e.preventDefault();
        openPalette(next);
      }
    }
    // Consumes the pending open too, so a later event-driven open does not replay it.
    const onSearch = () => openPalette(takePendingOpen() ?? "search");
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, onSearch);
    // Asked for before this mounted (the AfterIdle early trigger): open in that mode now.
    const pending = takePendingOpen();
    if (pending) openPalette(pending);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, onSearch);
    };
  }, [openPalette]);

  // Capture-phase Tab / Shift+Tab & Alt/Ctrl+1/2/3 tab-switching while open,
  // running before Modal's focus-trap so Tab switches modes cleanly.
  useEffect(() => {
    if (!open) return;
    function onPaletteTab(e: KeyboardEvent) {
      if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const inSearchBox = e.target === inputRef.current;
        if (mode !== "literature" || inSearchBox) {
          e.preventDefault();
          e.stopPropagation();
          const dir = e.shiftKey ? -1 : 1;
          setMode((cur) => {
            const idx = PALETTE_MODES.indexOf(cur);
            return PALETTE_MODES[(idx + dir + PALETTE_MODES.length) % PALETTE_MODES.length]!;
          });
          setActive(0);
          requestAnimationFrame(() => inputRef.current?.focus());
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "/") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        requestShortcuts();
        return;
      }
      if ((e.altKey || e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "1" || e.key === "2" || e.key === "3")) {
        e.preventDefault();
        e.stopPropagation();
        setMode(PALETTE_MODES[Number(e.key) - 1]!);
        setActive(0);
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }
    window.addEventListener("keydown", onPaletteTab, true);
    return () => window.removeEventListener("keydown", onPaletteTab, true);
  }, [open, mode]);

  /**
   * Ranked hits as palette rows, shared by both search paths.
 *
 * Extracted because the keyword pass and the hybrid pass produce the same
 * `SearchHit` shape and must render identically — a semantic hit that looked
 * different from a keyword hit would tell the reader which arm found it, which
 * is not a distinction they asked for.
 */
  const rowsFromHits = useCallback(
    (hits: readonly SearchHit[]): JumpItem[] => {
      if (hits.length === 0) return [];
      const byKey = new Map(items.map((item) => [`${item.kind}:${item.id}`, item]));
      // Fold every paper hit (paper metadata + PDF pages + highlights) into ONE
      // canonical row per paper, collecting matched page numbers ("p. 3, 6").
      const paperPages = new Map<string, number[]>();
      const paperRows = new Map<string, JumpItem>();
      const out: JumpItem[] = [];
      const seen = new Set<string>();

      for (const hit of hits) {
        const kind = hit.kind as JumpItem["kind"];
        if (kind === "paper" || isInDocument(kind)) {
          const paperId = hit.entityId;
          const page = isInDocument(kind) ? (hit.page ?? 0) + 1 : null;
          if (page !== null) {
            const list = paperPages.get(paperId) ?? [];
            list.push(page);
            paperPages.set(paperId, list);
          }
          const existing = paperRows.get(paperId);
          if (existing) {
            if (!existing.excerpt?.text && hit.excerpt?.text) existing.excerpt = hit.excerpt;
            if (!existing.updatedAt && hit.updatedAt) existing.updatedAt = hit.updatedAt;
            continue;
          }
          const known = byKey.get(`paper:${paperId}`);
          const row: JumpItem = {
            ...(known ?? {
              title: hit.title,
              label: hit.title,
              detail: "paper",
              id: paperId,
              kind: "paper" as const,
              href: hit.href,
            }),
            // If matched only inside the PDF/highlight, jumping lands on that page.
            href: known && kind === "paper" ? known.href : hit.href,
            excerpt: hit.excerpt,
            updatedAt: hit.updatedAt,
          };
          paperRows.set(paperId, row);
          out.push(row);
          continue;
        }
        const known = byKey.get(`${kind}:${hit.entityId}`);
        const base = known ?? {
          title: hit.title,
          label: hit.title,
          detail: kind,
          id: hit.entityId,
          kind,
          href: hit.href,
        };
        const dedupeKey = `${base.kind}:${base.id}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push({ ...base, excerpt: hit.excerpt, updatedAt: hit.updatedAt });
      }

      for (const [paperId, pages] of paperPages) {
        const row = paperRows.get(paperId);
        if (!row) continue;
        const pageLabel = formatMatchedPages(pages);
        if (pageLabel) row.detail = `paper · ${pageLabel}`;
      }
      return out;
    },
    [items],
  );

  /**
   * The ranked result for the current query, keyword first and semantic once it
   * answers.
   *
   * The keyword pass is synchronous, so the palette never waits to show something.
   * The hybrid pass runs after it and replaces the rows when it resolves — which
   * is what makes turning semantic search on a change of *results* rather than a
   * change of nothing. Before this, `enableSemanticSearch` built and stored the
   * whole index and every screen still queried the keyword arm alone; the only
   * caller of `searchHybrid` was its own test.
   *
   * Two guards, because a query is typed one character at a time. A stale answer
   * must not overwrite a newer one (`settled` records the query it answered), and
   * it must not land after the palette closes.
   */
  const [semanticRows, setSemanticRows] = useState<JumpItem[] | null>(null);
  useEffect(() => {
    const q = query.trim();
    setSemanticRows(null);
    if (!q || !indexReady) return;
    let live = true;
    void searchHybrid(q, { limit: 60, kinds: PALETTE_KINDS, excerpts: true })
      .then((hits) => {
        if (!live) return;
        // An empty answer is kept too: the fused ranking drops keyword hits that
        // matched only a word or two of the question, so nothing is its verdict
        // that nothing is about it. Discarding it left the raw keyword rows up,
        // and "how cooking pasta works" listed papers that share "works".
        setSemanticRows(rowsFromHits(hits));
      })
      .catch(() => {
        // The keyword rows are already on screen; nothing to do.
      });
    return () => {
      live = false;
    };
  }, [query, indexReady, searchHybrid, rowsFromHits]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return items.slice(0, 30);

    // Direct title matches always come first (exact phrase / all-token title
    // matches beat fuzzy body hits and include newly added papers immediately).
    const titleMatches = rankTitleMatches(items, q);
    const indexRows =
      semanticRows !== null
        ? semanticRows
        : rowsFromHits(searchIndex(q, { limit: 60, kinds: PALETTE_KINDS, excerpts: true }));

    if (titleMatches.length === 0) return indexRows.slice(0, 30);
    if (indexRows.length === 0) return titleMatches;

    // Enrich title matches with any excerpt/updatedAt from the index, then
    // append remaining non-duplicate index hits.
    const indexByKey = new Map(indexRows.map((row) => [`${row.kind}:${row.id}`, row]));
    const seen = new Set<string>();
    const merged: JumpItem[] = [];
    for (const item of titleMatches) {
      const k = `${item.kind}:${item.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const indexed = indexByKey.get(k);
      merged.push(
        indexed
          ? { ...item, detail: indexed.detail ?? item.detail, excerpt: indexed.excerpt, updatedAt: indexed.updatedAt }
          : item,
      );
    }
    for (const row of indexRows) {
      const k = `${row.kind}:${row.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(row);
    }
    return merged.slice(0, 30);
  }, [items, query, searchIndex, rowsFromHits, semanticRows]);

  /** The chosen order applies to search results only, not the empty-query list. */
  const sorted = useMemo(
    () => (mode === "search" && query.trim() ? sortHits(filtered, sort === "type" ? "relevance" : sort) : filtered),
    [mode, query, filtered, sort],
  );

  /** Pages the nav reaches, plus Settings, which lives in the account menu. */
  const pages = useMemo(() => {
    const all = [registry.homeNavItem, ...registry.navItems, { key: "settings", label: "Settings", path: "/settings" }];
    return all.filter((page, index) => all.findIndex((other) => other.path === page.path) === index);
  }, [registry]);

  const go = useCallback(
    (item: JumpItem) => {
      saveHistory(readyCore().rememberSearchQuery(history, query));
      // Only entity screens are recent targets; a PDF page or a highlight is a
      // location inside one, and recording it would push the paper itself out of
      // the list.
      if (!isInDocument(item.kind)) {
        rememberRecentTarget(getContainer().projects.context.projectId, {
          kind: item.kind,
          id: item.id,
          title: item.title,
          href: item.href,
        });
      }
      setOpen(false);
      router.push(item.href);
    },
    [history, query, router, saveHistory],
  );

  const entries = useMemo(() => {
    const leave = (then: () => void) => () => {
      setOpen(false);
      then();
    };
    const keys = readyCore().shortcutTable();
    const fromMenu = menuActions.map((action) => ({
      key: action.id,
      label: action.label,
      run: leave(() => void desktop()?.invokeMenuItem?.(action.id).catch(() => undefined)),
    }));
    // In a browser there is no menu to borrow Documentation from.
    const docs = menuActions.some((action) => action.id === "action:docs")
      ? []
      : [{ key: "docs", label: "Documentation", run: leave(() => window.open(DOCS_URL, "_blank", "noopener")) }];
    const actions: Omit<Entry, "group">[] = [
      ...paletteCommands(commands).map((c) => ({ key: c.key, label: c.label, hint: c.shortcut, run: leave(c.run) })),
      {
        key: "workspace-search",
        label: "Search workspace",
        hint: readyCore().shortcutLabel(keys["workspace-search"] ?? "", mac),
        run: () => {
          setMode("search");
          setQuery("");
          setActive(0);
        },
      },
      ...fromMenu,
      ...docs,
      ...settingsPaletteActions(desktop()).map((row) => ({
        key: row.key,
        label: row.label,
        run: leave(() => goToRoute(row.path, (to) => router.push(to))),
      })),
    ];
    const toPage = (page: (typeof pages)[number]): Entry => ({
      group: "Pages",
      key: `page:${page.path}`,
      label: `Go to ${page.label}`,
      run: leave(() => router.push(page.path)),
    });
    // Commands: pages and actions only, all of them before anything is typed.
    if (mode === "commands") {
      return groupPaletteRows<Entry>([
        ...commandMatches(pages.map(toPage), query),
        ...commandMatches(actions, query).map((action) => ({ ...action, group: "Actions" as const })),
      ]);
    }
    if (mode === "literature") return [];
    const hitRows: Entry[] = sorted.map((c) => ({
      group: !query.trim() && c.recent ? ("Recent" as const) : HIT_GROUP[c.kind],
      key: `${c.kind}-${c.id}`,
      label: c.label,
      meta: c.detail,
      excerpt: c.excerpt,
      updatedAt: c.updatedAt,
      run: () => go(c),
    }));
    const pageRows: Entry[] = matchingPages(pages, query).map((page) => ({
      group: "Pages" as const,
      key: `page:${page.path}`,
      label: page.label,
      run: leave(() => router.push(page.path)),
    }));
    const actionRows: Entry[] = [
      ...modPaletteHits.map((hit) => ({
        group: "Actions" as const,
        key: `mod-palette:${hit.id}`,
        label: hit.label,
        meta: hit.meta,
        run: leave(hit.run),
      })),
      ...matchingPages(actions, query).map((action) => ({ ...action, group: "Actions" as const })),
    ];

    // Active search defaults to a single relevance-ranked Results list across
    // papers, notes, and sections; choosing "By type" splits them into buckets.
    if (query.trim() && sort !== "type") {
      const grouped: { label: string; rows: Entry[] }[] = [];
      if (hitRows.length > 0) grouped.push({ label: "Results", rows: hitRows });
      if (pageRows.length > 0) grouped.push({ label: "Pages", rows: pageRows });
      if (actionRows.length > 0) grouped.push({ label: "Actions", rows: actionRows });
      return grouped;
    }

    return groupPaletteRows([...pageRows, ...hitRows, ...actionRows]);
  }, [mode, pages, query, sorted, sort, router, menuActions, mac, commands, go, modPaletteHits]);

  /** Turn a fruitless search into the note it was looking for. */
  const createFromQuery = useCallback(async () => {
    setCreateError(null);
    const result = await createNoteFromQuery(query, (input) => getContainer().vault.manageVaultPage.add(input));
    if (!result) return;
    if (!result.ok) {
      // The palette stays open with the query, so the user can retry.
      setCreateError(result.error);
      return;
    }
    const { page } = result;
    saveHistory(readyCore().rememberSearchQuery(history, query.trim()));
    setOpen(false);
    router.push(`/notes?page=${encodeURIComponent(page.id)}`);
  }, [query, history, router, saveHistory]);

  // Include the Create Note fallback and Literature Search row in keyboard navigation
  // so Up/Down arrows and Enter work on every visible option.
  const extraActions = useMemo(() => {
    if (mode !== "search") return [] as { key: string; run: () => void }[];
    const list: { key: string; run: () => void }[] = [];
    if (filtered.length === 0 && query.trim()) {
      list.push({ key: "__create_note__", run: () => void createFromQuery() });
    }
    if (query.trim().length >= 2) {
      list.push({
        key: "__search_literature__",
        run: () => {
          saveHistory(readyCore().rememberSearchQuery(history, query.trim()));
          setMode("literature");
        },
      });
    }
    return list;
  }, [mode, filtered.length, query, createFromQuery, history, saveHistory]);

  const flat = useMemo(() => entries.flatMap((group) => group.rows), [entries]);
  const flatIndex = useMemo(() => new Map(flat.map((row, index) => [row, index])), [flat]);
  const totalNavigable = flat.length + extraActions.length;
  const clampedActive = totalNavigable > 0 ? Math.min(active, totalNavigable - 1) : 0;

  useEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ block: "nearest" });
  }, [clampedActive, open, mode]);

  if (!open) return null;

  return (
    <Modal
      variant="palette"
      title="Jump to"
      onClose={() => setOpen(false)}
      className="jump-to-dialog"
      onKeyDown={(e) => {
        // Ctrl+J/K and Ctrl+N/P alongside the arrows, so hands stay on the
        // home row. Ctrl is required: plain j/k must still type.
        const vimDown = e.ctrlKey && (e.key === "j" || e.key === "n");
        const vimUp = e.ctrlKey && (e.key === "k" || e.key === "p");
        if (preview && e.key === "Escape") {
          // Close the preview, not the palette; React stops this before the
          // Modal's document listener sees it.
          e.preventDefault();
          e.stopPropagation();
          setPreview(false);
        } else if (mode === "search" && readyCore().isPreviewKey(chordOf(e), e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          setPreview((now) => !now);
        } else if (mode !== "literature" && (e.key === "ArrowDown" || vimDown)) {
          e.preventDefault();
          setActive((i) => (totalNavigable > 0 ? Math.min(i + 1, totalNavigable - 1) : 0));
        } else if (mode !== "literature" && (e.key === "ArrowUp" || vimUp)) {
          e.preventDefault();
          setActive((i) => Math.max(i - 1, 0));
        } else if (mode !== "literature" && e.key === "Enter" && totalNavigable > 0) {
          e.preventDefault();
          if (clampedActive < flat.length) {
            flat[clampedActive]!.run();
          } else {
            extraActions[clampedActive - flat.length]?.run();
          }
        }
      }}
    >
      <div className="jump-to-head">
        <input
          ref={inputRef}
          autoFocus
          placeholder={
            mode === "commands"
              ? "Run a command…"
              : mode === "literature"
                ? "Search OpenAlex, Semantic Scholar, arXiv…"
                : "Jump to paper, note, or section…"
          }
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCreateError(null);
            setActive(0);
          }}
          aria-label="Search"
        />
        <ViewSwitch
          label="Palette mode"
          value={mode}
          onChange={(next) => {
            setMode(next);
            setActive(0);
          }}
          options={[
            { value: "search", label: "Search" },
            { value: "literature", label: "Literature" },
            { value: "commands", label: "Commands" },
          ]}
        />
        <CloseButton size="sm" label="Close search" onClick={() => setOpen(false)} />
      </div>
      {mode === "search" && !query.trim() && history.length > 0 && (
        <ul className="jump-to-history" aria-label="Recent searches">
          <li className="jump-to-meta" style={{ alignSelf: "center" }} aria-hidden="true">
            Recent searches:
          </li>
          {history.slice(0, 6).map((entry) => (
            <li key={entry}>
              <Chip
                onClick={() => setQuery(entry)}
                onRemove={() => saveHistory(readyCore().forgetSearchQuery(history, entry))}
                removeLabel={`Remove “${entry}” from recent searches`}
              >
                {entry}
              </Chip>
            </li>
          ))}
        </ul>
      )}
      {mode === "literature" ? (
        <div className="jump-to-scroll-wrap">
          <div ref={literatureRef} className="jump-to-literature">
            {query.trim().length < 2 ? (
              <p className="muted" style={{ margin: "8px 4px" }}>
                Type at least 2 characters to search OpenAlex, Semantic Scholar, and arXiv directly.
              </p>
            ) : (
              <PaperDiscoverResults
                query={query}
                status="to_read"
                library={libraryPapers}
                keyboardNav
                onAdded={() => {
                  void reload();
                }}
                onOpenPaper={(paperId) => {
                  setOpen(false);
                  router.push(`/papers?paper=${encodeURIComponent(paperId)}`);
                }}
              />
            )}
          </div>
          <OverlayScrollbar scrollRef={literatureRef} />
        </div>
      ) : (
      <>
      <div className="jump-to-scroll-wrap">
      <ul ref={listRef} className="jump-to-list" role="listbox">
        {entries.map((group, groupIndex) => (
          <li key={group.label} role="presentation">
            <div className="jump-to-group" role="presentation" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <span>{group.label}</span>
              {groupIndex === 0 && mode === "search" && query.trim() && filtered.length > 1 && (
                <span role="group" aria-label="Sort results" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {HIT_SORTS.map((option) => (
                    <Chip
                      key={option.value}
                      pressed={sort === option.value}
                      onClick={() => {
                        setSort(option.value);
                        setActive(0);
                      }}
                    >
                      {option.label}
                    </Chip>
                  ))}
                </span>
              )}
            </div>
            <ul role="group" aria-label={group.label}>
              {group.rows.map((c) => {
                const i = flatIndex.get(c) ?? -1;
                return (
                <li key={c.key} role="option" aria-selected={i === clampedActive}>
                  <RowButton current={i === clampedActive} onClick={c.run}>
                    <div className="jump-to-row-body">
                      <div className="jump-to-row-head">
                        <span className="jump-to-row-title">
                          {mode === "search" && query.trim() ? renderHighlightedTitle(c.label, query) : c.label}
                        </span>
                        {c.meta && <span className="jump-to-meta">{c.meta}</span>}
                        {c.hint && <kbd className="jump-to-hint">{c.hint}</kbd>}
                      </div>
                      {c.excerpt && c.excerpt.text && (
                        <div className="jump-to-excerpt">
                          {readyCore().excerptSegments(c.excerpt).map((segment, index) =>
                            segment.highlighted ? (
                              <mark key={index}>{segment.text}</mark>
                            ) : (
                              <span key={index}>{segment.text}</span>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  </RowButton>
                </li>
                );
              })}
            </ul>
          </li>
        ))}
        {mode === "search" && filtered.length === 0 && query.trim() && (
          <JumpToCreateRow query={query} selected={clampedActive === flat.length} onCreate={() => void createFromQuery()} />
        )}
      </ul>
      <OverlayScrollbar scrollRef={listRef} />
      </div>
      {mode === "search" && query.trim().length >= 2 && (() => {
        const discoverSelected =
          clampedActive === flat.length + (filtered.length === 0 && query.trim() ? 1 : 0);
        return (
        <div
          className="jump-to-discover"
          role="option"
          aria-selected={discoverSelected}
        >
          <RowButton
            current={discoverSelected}
            onClick={() => {
              const q = query.trim();
              saveHistory(readyCore().rememberSearchQuery(history, q));
              setMode("literature");
            }}
          >
            <div className="jump-to-row-body">
              <div className="jump-to-row-head">
                <span className="jump-to-row-title">Search literature for “{query.trim()}”</span>
                <span className="jump-to-meta">OpenAlex · Semantic Scholar · arXiv</span>
              </div>
            </div>
          </RowButton>
        </div>
        );
      })()}
      </>
      )}
      {mode === "search" && indexReady && (
        <AskLibraryRow
          query={query}
          search={(q) => searchHybrid(q, { limit: 8, kinds: PALETTE_KINDS, excerpts: true })}
          onOpen={(href) => {
            setOpen(false);
            router.push(href);
          }}
        />
      )}
      {createError ? <FormError reportable={false}>{createError}</FormError> : null}
      {preview && flat[clampedActive] && <JumpPreview entry={flat[clampedActive]!} />}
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
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setOpen(false);
              requestShortcuts();
            }}
          >
            <kbd>{readyCore().shortcutLabel("⌘/", mac)}</kbd> Shortcuts
          </Button>
        </span>
      </div>
    </Modal>
  );
}
