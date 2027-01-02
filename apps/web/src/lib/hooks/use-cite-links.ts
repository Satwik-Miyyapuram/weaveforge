"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { getContainer } from "@/bootstrap";
import { cacheProjectId, registerRepoCacheEntry } from "@/lib/cache/parts-1";
import type { WikilinkResolver } from "@/components/markdown/markdown";
import { typedCore } from "@/lib/rust-core";

export type CiteLinkEntry = { id: string; title: string };

/** One autocomplete option — `[[title]]` insert, or formatted cite when paper is set. */
export type CiteCompletion = {
  title: string;
  /** Shown in the completion list (e.g. Author (year) · Title). */
  label: string;
  detail?: string;
  /** Paper fields for non-wikilink citation formats (Phase C2). */
  paper?: {
    id: string;
    title: string;
    authors: readonly string[];
    year?: number;
    doi?: string;
    arxivId?: string;
    bibtex?: string;
    metadata?: Record<string, unknown>;
  };
};

export interface CiteLinkCatalog {
  titles: string[];
  completions: CiteCompletion[];
  notes: CiteLinkEntry[];
  papers: CiteLinkEntry[];
  sections: CiteLinkEntry[];
}

const EMPTY: CiteLinkCatalog = {
  titles: [],
  completions: [],
  notes: [],
  papers: [],
  sections: [],
};

/** The completion row a paper makes: `Author (year) · Title`. Shared with the workspace. */
export function paperCiteLabel(
  paper: {
    id: string;
    title: string;
    authors: readonly string[];
    year?: number;
    doi?: string;
    arxivId?: string;
    bibtex?: string;
    metadata?: Record<string, unknown>;
  },
): CiteCompletion {
  const author =
    paper.authors.length === 0
      ? ""
      : paper.authors.length === 1
        ? paper.authors[0]!
        : `${paper.authors[0]!} et al.`;
  const yearBit = paper.year != null ? `(${paper.year})` : "";
  const head = [author, yearBit].filter(Boolean).join(" ");
  return {
    title: paper.title,
    label: head ? `${head} · ${paper.title}` : paper.title,
    detail: "paper",
    paper: {
      id: paper.id,
      title: paper.title,
      authors: paper.authors,
      year: paper.year,
      doi: paper.doi,
      arxivId: paper.arxivId,
      bibtex: paper.bibtex,
      metadata: paper.metadata,
    },
  };
}

/**
 * The catalog of the open project, shared by every editor and ink layer on screen:
 * each one mounting on a Text/Ink switch would otherwise scan the whole workspace again.
 * It sits in the repository caches, so a write to papers, notes or sections drops it.
 */
const sharedCatalog: Map<string, Promise<unknown>> = new Map();
let sharedFor: unknown;
let sharedDisposers: (() => void)[] = [];

/** Load note/paper/report titles for cite autocomplete and wikilink resolution. */
export function loadCiteLinkCatalog(): Promise<CiteLinkCatalog> {
  const c = getContainer();
  if (sharedFor !== c) {
    for (const dispose of sharedDisposers) dispose();
    sharedDisposers = [];
    sharedFor = c;
    sharedCatalog.clear();
    for (const resourceType of ["paper", "vault_page", "report_section"] as const) {
      sharedDisposers.push(registerRepoCacheEntry({ resourceType, cache: sharedCatalog, settled: new Map() }));
    }
  }
  const key = cacheProjectId() ?? "";
  let catalog = sharedCatalog.get(key) as Promise<CiteLinkCatalog> | undefined;
  if (!catalog) {
    catalog = loadFreshCatalog(c, key);
    sharedCatalog.set(key, catalog);
  }
  return catalog;
}

async function loadFreshCatalog(c: ReturnType<typeof getContainer>, key: string): Promise<CiteLinkCatalog> {
  let hadError = false;
  const onError = () => {
    hadError = true;
    return null;
  };
  const [papersData, vaultData, reportData] = await Promise.all([
    c.papers.loadScreenData().catch(onError),
    c.vault.loadScreenData().catch(onError),
    c.report.loadScreenData().catch(onError),
  ]);
  if (hadError) sharedCatalog.delete(key);
  return citeCatalogFrom(papersData?.papers ?? [], vaultData?.flat ?? [], reportData?.flat ?? []);
}

/**
 * The catalog for these rows: papers, then notes, then sections. A title is
 * offered once, by the first row that has it, case and spacing ignored.
 */
export function citeCatalogFrom(
  paperRows: readonly Parameters<typeof paperCiteLabel>[0][],
  noteRows: readonly CiteLinkEntry[],
  sectionRows: readonly CiteLinkEntry[],
): CiteLinkCatalog {
  const papers = paperRows.map((p) => ({ id: p.id, title: p.title }));
  const notes = noteRows.map((n) => ({ id: n.id, title: n.title }));
  const sections = sectionRows.map((s) => ({ id: s.id, title: s.title }));

  const completions: CiteCompletion[] = [];
  const seen = new Set<string>();
  const titles: string[] = [];
  const add = (title: string, completion: () => CiteCompletion) => {
    const key = typedCore().normalizeTitleKey(title);
    if (!key || seen.has(key)) return;
    seen.add(key);
    titles.push(title);
    completions.push(completion());
  };

  for (const p of paperRows) add(p.title, () => paperCiteLabel(p));
  for (const n of notes) add(n.title, () => ({ title: n.title, label: n.title, detail: "note" }));
  for (const s of sections) add(s.title, () => ({ title: s.title, label: s.title, detail: "section" }));

  return { titles, completions, notes, papers, sections };
}

/** Project-scoped cite targets for editors and markdown previews. */
export function useCiteLinkCatalog(): CiteLinkCatalog {
  const [catalog, setCatalog] = useState<CiteLinkCatalog>(EMPTY);
  useEffect(() => {
    let cancelled = false;
    void loadCiteLinkCatalog().then((next) => {
      if (!cancelled) setCatalog(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return catalog;
}

export function makeWikilinkResolver(
  notes: readonly CiteLinkEntry[],
  papers: readonly CiteLinkEntry[],
  sections: readonly CiteLinkEntry[] = [],
): WikilinkResolver {
  const noteMap = new Map(notes.map((n) => [typedCore().normalizeTitleKey(n.title), n.id]));
  const paperMap = new Map(papers.map((p) => [typedCore().normalizeTitleKey(p.title), p.id]));
  const sectionMap = new Map(sections.map((s) => [typedCore().normalizeTitleKey(s.title), s.id]));
  return (target) => {
    const key = typedCore().normalizeTitleKey(target);
    const noteId = noteMap.get(key);
    if (noteId) return { href: `/notes?page=${encodeURIComponent(noteId)}`, unresolved: false };
    const paperId = paperMap.get(key);
    if (paperId) return { href: `/papers?paper=${encodeURIComponent(paperId)}`, unresolved: false };
    const sectionId = sectionMap.get(key);
    if (sectionId) {
      return { href: `/report?section=${encodeURIComponent(sectionId)}`, unresolved: false };
    }
    return { href: "#", unresolved: true };
  };
}

/** Click handler for `a[data-wikilink]` anchors rendered by ShikiMarkdown. */
export function useWikilinkClick(
  onCreateNote?: (title: string) => void,
): (event: React.MouseEvent<HTMLElement>) => void {
  const router = useRouter();
  return useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
      const anchor = (event.target as HTMLElement).closest("a[href]");
      if (!anchor || anchor.getAttribute("target")) return;
      const href = anchor.getAttribute("href") ?? "";
      const wikilink = anchor.hasAttribute("data-wikilink");
      // A root-relative `[label](/notes?page=…)` is an in-app link like a
      // wikilink; through the router it is a route change, left to the
      // browser it is a full reload.
      if (!wikilink && !href.startsWith("/")) return;
      event.preventDefault();
      const create = anchor.getAttribute("data-create");
      if (create != null) {
        onCreateNote?.(create);
        return;
      }
      if (href && href !== "#") router.push(href);
    },
    [router, onCreateNote],
  );
}

/** Resolver + click handler bound to the live cite catalog. */
export function useWikilinkNavigation(onCreateNote?: (title: string) => void) {
  const catalog = useCiteLinkCatalog();
  const resolveWikilink = useMemo(
    () => makeWikilinkResolver(catalog.notes, catalog.papers, catalog.sections),
    [catalog.notes, catalog.papers, catalog.sections],
  );
  const onWikilinkClick = useWikilinkClick(onCreateNote);
  return { catalog, resolveWikilink, onWikilinkClick };
}
