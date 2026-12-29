"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import { CloseButton } from "./button";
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

/** The sort chips' labels (UI copy). */
const HIT_SORTS: readonly { value: HitSort; label: string }[] = [
  { value: "relevance", label: "Best match" },
  { value: "newest", label: "Newest" },
  { value: "title", label: "A–Z" },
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

/** The footer's key chips, with the platform's own modifier (UI copy). */
function paletteKeys(mac: boolean): { keys: string[]; label: string }[] {
  return [
    { keys: ["↑", "↓"], label: "move" },
    { keys: ["Tab"], label: "switch tab" },
    { keys: ["Enter"], label: "open" },
    { keys: ["Esc"], label: "close" },
    { keys: [readyCore().shortcutLabel("⌘K", mac)], label: "search" },
    { keys: [readyCore().shortcutLabel("⌘⇧L", mac)], label: "literature" },
    { keys: [readyCore().shortcutLabel("⌘⇧P", mac)], label: "commands" },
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
  pdf: "In papers",
  annotation: "In papers",
};

const HISTORY_KEY = "thesis.search.history";

function readHistory(): string[] {
  return readyCore().normalizeSearchHistory(readStoredJson<unknown>(HISTORY_KEY, []));
}

/** Storage disabled or full: history is a convenience, not state. */
function writeHistory(history: readonly string[]): void {
  writeStoredJson(HISTORY_KEY, history);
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
  const [sort, setSort] = useState<HitSort>("relevance");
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
      return hits.map((hit) => {
        const kind = hit.kind as JumpItem["kind"];
        const inDocument = isInDocument(kind);
        // An in-document hit never reuses the paper's catalog entry: it has to
        // keep its own page-specific href, or every highlight would navigate to
        // the top of the paper.
        const known = inDocument ? undefined : byKey.get(`${kind}:${hit.entityId}`);
        const page = (hit.page ?? 0) + 1;
        const base = known ?? {
          title: hit.title,
          label: hit.title,
          // "PDF · page 12" reads better than a bare kind for a page hit.
          detail:
            kind === "pdf"
              ? `PDF · page ${page}`
              : kind === "annotation"
                ? `highlight · page ${page}`
                : kind,
          // The hit's own document id for in-document rows. The old
          // `${entityId}#${kind}${page}` was shared by every highlight on the
          // same page of the same paper, so React got duplicate keys and drew
          // one highlight five times in place of five different ones.
          id: inDocument ? hit.id : hit.entityId,
          kind,
          href: hit.href,
        };
        return { ...base, excerpt: hit.excerpt, updatedAt: hit.updatedAt };
      }).filter((row, index, rows) =>
        // One row per key: two hits resolving to the same entity (a note found
        // by its title and its body) would otherwise render twice.
        rows.findIndex((other) => other.kind === row.kind && other.id === row.id) === index,
      );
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
    void searchHybrid(q, { limit: 30, kinds: PALETTE_KINDS, excerpts: true })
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

    // Index not built yet, or genuinely no ranked match: the substring pass
    // still answers, so a title typed out is never hidden.
    const lower = q.toLowerCase();
    const bySubstring = () =>
      items
        .filter((c) => c.label.toLowerCase().includes(lower) || c.title.toLowerCase().includes(lower))
        .slice(0, 30);

    // The hybrid answer wins when it has arrived: the keyword ranking, stricter
    // about partial matches, fused with the encoder's nearest passages.
    if (semanticRows) return semanticRows.length > 0 ? semanticRows : bySubstring();

    const hits = searchIndex(q, { limit: 30, kinds: PALETTE_KINDS, excerpts: true });
    const ranked = rowsFromHits(hits);
    if (ranked.length > 0) return ranked;
    return bySubstring();
  }, [items, query, searchIndex, rowsFromHits, semanticRows]);

  /** The chosen order applies to search results only, not the empty-query list. */
  const sorted = useMemo(
    () => (mode === "search" && query.trim() ? sortHits(filtered, sort) : filtered),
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
    const rows: Entry[] = [
      ...matchingPages(pages, query).map((page) => ({
        group: "Pages" as const,
        key: `page:${page.path}`,
        label: page.label,
        run: leave(() => router.push(page.path)),
      })),
      ...sorted.map((c) => ({
        group: c.recent ? ("Recent" as const) : HIT_GROUP[c.kind],
        key: `${c.kind}-${c.id}`,
        label: c.label,
        meta: c.detail,
        excerpt: c.excerpt,
        updatedAt: c.updatedAt,
        run: () => go(c),
      })),
      ...modPaletteHits.map((hit) => ({
        group: "Actions" as const,
        key: `mod-palette:${hit.id}`,
        label: hit.label,
        meta: hit.meta,
        run: leave(hit.run),
      })),
      ...matchingPages(actions, query).map((action) => ({ ...action, group: "Actions" as const })),
    ];
    return groupPaletteRows(rows);
  }, [mode, pages, query, sorted, router, menuActions, mac, commands, go, modPaletteHits]);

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
                        <span className="jump-to-row-title">{c.label}</span>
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
      {preview && flat[active] && <JumpPreview entry={flat[active]!} />}
      <p className="muted jump-to-meta jump-to-keys">
        {paletteKeys(mac).map((hint) => (
          <span key={hint.label}>
            {hint.keys.map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}{" "}
            {hint.label}
          </span>
        ))}
        {mode === "search" && (
          <span>
            <kbd>Shift</kbd>
            <kbd>Space</kbd> preview
          </span>
        )}
        {mode === "literature" && (
          <span>
            <kbd>Shift</kbd>
            <kbd>Enter</kbd> add &amp; read
          </span>
        )}
      </p>
    </Modal>
  );
}
