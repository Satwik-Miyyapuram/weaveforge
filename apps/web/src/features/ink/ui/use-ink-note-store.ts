"use client";

/**
 * The note's own saves: the header and body written late, the sidecar loaded
 * once (§4).
 *
 * Every stroke is saved late — a stroke ends, a timer starts, and when it
 * fires the worker hands back the page's chunk, which goes to the store, and
 * the body's header goes to `onSave` with the page count and order. Nothing
 * is written mid-stroke. The header and the body are read by one function
 * because two things must agree: what gets saved, and the attachment index a
 * page's chunk carries — the index counts the `vault:` refs in *this* body,
 * so a body built anywhere else would count a different one.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { flushWhenHidden, holdCloseWhile } from "@/lib/desktop/close-flush";
import { logToApp } from "@/lib/error-report/app-log";
import { readyCore, typedCore } from "@/lib/rust-core";

import { awaitInkWrites, beginInkSave, getInkSaveStatus, trackInkWrite } from "../application/parts";
import { decideInkWrite } from "./ink-save-decision";
import type { InkSave } from "./use-ink-worker-rpc";
import { decodeInkFlowChunk, type InkNoteLayout, type InkNoteMeta } from "@weaveforge/core";
import { inkFlowingPages } from "../application/ink-flowing-flag";
import { flowingNoteText, flowingSheetChunk, flowingSheetsFromSave, loadFlowingNote, sameChunk } from "./ink-flowing-note";
import { migrateToFlowingNote } from "./ink-flowing-migrate";
import { migrateFlowingToPaged } from "./ink-paged-migrate";

import {
  InkNoFolderError,
  availableInkChunkCodec,
  loadInkPages,
  type InkChunkStore,
  type InkStoredPage,
} from "../application/parts-1";

/** What the saves need from the host. */
export interface InkNoteStoreDeps {
  /** The note whose sidecar holds the pages. */
  noteId: string;
  /** Where the body goes when a page, the order or the text layer changes. */
  onSave?: (body: string) => Promise<void>;
  /** The note's body as the file now holds it; a change made elsewhere reloads the ink. */
  body?: string;
  /** The sidecar. */
  chunks: InkChunkStore;
  /** The note's header, as it will be written back. */
  metaRef: { current: InkNoteMeta };
  /** The pages, once the sidecar has answered. */
  pagesRef: { current: InkStoredPage[] | null };
  /** The text layer's pages, for the body (§4.2). */
  textPagesRef: { current: string[] };
  /** The worker's chunk bytes for the current page. */
  requestSave: () => Promise<InkSave>;
  /** 0-based: the page whose chunk a save writes. */
  pageIndex: number;
  /** How many pages the note has; a blank-page append lands after the last. */
  pageCount: number;
  /** The page count, kept by the host, grown by a load and by an insert. */
  setPageCount: (count: number) => void;
  /** The page index, clamped by a load and moved by a flip or an append. */
  setPageIndex: (index: number | ((index: number) => number)) => void;
  /** The rows a source line wraps to on an A4 sheet; with it, the note may load flowing. */
  rowsOfLine?: (line: string) => number;
  /** Where a note's old body and chunks are copied before it moves between paged and flowing; without it, none moves. */
  backup?: InkNoteBackup;
  /**
   * Show a paged note with no page image as one sheet: the worker holds every
   * page as one surface and each save is cut back into the pages' own chunks.
   */
  seamless?: boolean;
}

/** Copies a note's body and chunks aside, keyed by chunk id; throws when it cannot. */
export type InkNoteBackup = (noteId: string, body: string, chunks: ReadonlyMap<string, Uint8Array>) => Promise<void>;

/** How long after the last stroke the page is written. */
export const INK_SAVE_DELAY_MS = 1200;

/** Shown when the sidecar load failed: no page is known, so nothing is saved. */
export const INK_LOAD_FAILED =
  "This note's ink could not be loaded, so nothing drawn here will be saved. Close and reopen the note to try again.";
/** Shown on the desktop when no workspace folder is open: ink lives in the folder. */
export const INK_NEEDS_FOLDER =
  "Open a workspace folder to see this note's ink. On the desktop, ink is stored in the folder.";
/** Shown when a page's save failed: what is on screen may not be stored. */
export const INK_SAVE_FAILED =
  "The last change to this note's ink could not be saved. Keep the note open and draw again to retry.";
/** Shown when some pages failed to read: they show empty and are not saved. */
export const INK_PAGES_UNREADABLE =
  "Some pages could not be read. They show empty, and nothing drawn on them will be saved until the note is reopened.";

/** Notes being moved between flowing and paged: a second load of one waits for the first move. */
const migrations = new Map<string, Promise<unknown>>();

function migrateOnce<T>(noteId: string, migrate: () => Promise<T>): Promise<T> {
  const running = migrations.get(noteId) as Promise<T> | undefined;
  if (running) return running;
  const next = migrate().finally(() => migrations.delete(noteId));
  migrations.set(noteId, next);
  return next;
}

/**
 * A flowing chunk still on a page shown paged (its move back failed) reads as
 * unreadable: its strokes are relative to text, and a save would replace them.
 */
/** The note's pages as the one-sheet save sees them: any ink in any page, any page unreadable. */
function mergedRecord(pages: InkStoredPage[]): InkStoredPage {
  const chunk = pages.find((page) => page.chunk)?.chunk ?? null;
  return { ...pages[0]!, chunk, unreadable: pages.some((page) => page.unreadable) || undefined };
}

/**
 * Blank pages after the last one with ink or text: a one-sheet note shows no
 * page ends, so an empty page there is only empty paper. One page always stays.
 */
function trimBlankTail(pages: InkStoredPage[], texts: string[]): void {
  while (pages.length > 1) {
    const last = pages.length - 1;
    const page = pages[last]!;
    if (page.chunk || page.unreadable || (texts[last] ?? "").trim()) break;
    pages.pop();
    if (texts.length > pages.length) texts.length = pages.length;
  }
}

async function guardFlowChunks(pages: InkStoredPage[]): Promise<InkStoredPage[]> {
  const out: InkStoredPage[] = [];
  for (const page of pages) {
    if (!page.chunk) {
      out.push(page);
      continue;
    }
    const flow = await decodeInkFlowChunk(page.chunk, availableInkChunkCodec()).then(
      () => true,
      () => false,
    );
    out.push(flow ? { ...page, chunk: null, unreadable: true } : page);
  }
  return out;
}

export function useInkNoteStore(deps: InkNoteStoreDeps) {
  const {
    noteId,
    onSave,
    body,
    chunks,
    metaRef,
    pagesRef,
    textPagesRef,
    requestSave,
    pageIndex,
    pageCount,
    setPageCount,
    setPageIndex,
    rowsOfLine,
    backup,
    seamless: oneSheet = false,
  } = deps;

  /**
   * The header and the body as they now stand.
   *
   * One function rather than two because the body is read for two things that
   * must agree: what gets saved, and the attachment index a page's chunk
   * carries (§4.8) — the index counts the `vault:` refs in this body, so a
   * body built anywhere else would count a different one.
   */
  /** A flowing note's layout from its load; null while the note is paged. */
  const layoutRef = useRef<InkNoteLayout | null>(null);
  /** The text pages to write; a flowing note's are one (`flowingNoteText`). */
  const noteTextPages = useCallback((): string[] => {
    const texts = textPagesRef.current;
    return layoutRef.current && texts.length > 1 ? flowingNoteText(texts) : [...texts];
  }, [textPagesRef]);

  const noteBody = useCallback((): { meta: InkNoteMeta; body: string } => {
    const pages = pagesRef.current ?? [];
    const meta: InkNoteMeta = {
      ...metaRef.current,
      pages: pages.length,
      pageOrder: pages.map((entry) => entry.chunkId),
    };
    return {
      meta,
      body: readyCore().writeInkNoteBody(meta, typedCore().joinInkTextLayer(noteTextPages())),
    };
  }, [metaRef, pagesRef, noteTextPages]);

  /** Why the note's ink is not all there, or not all saved, when it is not. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  /**
   * Whether a stroke drawn now can be saved: only once the pages are known.
   * Until then (no folder, a failed load) the host takes no strokes, since
   * any it took would show as drawn and then be lost on reopen.
   */
  const [canInk, setCanInk] = useState(false);
  /** A save that failed: logged and shown, never dropped (21-18, 21-24). */
  const reportSaveFailure = useCallback(
    (err: unknown) => {
      logToApp({ level: "error", source: "ink", message: `Could not save the ink of ${noteId}`, detail: String(err) });
      if (noteIdRef.current === noteId) setLoadError(INK_SAVE_FAILED);
    },
    [noteId],
  );

  /** The bodies this note last wrote: one coming back from the file is no outside edit. */
  const ownBodiesRef = useRef<string[]>([]);
  const markOwn = useCallback((next: string) => {
    ownBodiesRef.current = [...ownBodiesRef.current.slice(-7), next];
  }, []);

  /** The body as the header and text layer now stand. Never rejects: a failure is reported. */
  const saveBodyOk = useCallback(async (): Promise<boolean> => {
    if (!pagesRef.current || !onSave) return true;
    const { meta, body: next } = noteBody();
    metaRef.current = meta;
    markOwn(next);
    try {
      await onSave(next);
      return true;
    } catch (err) {
      reportSaveFailure(err);
      return false;
    }
  }, [noteBody, onSave, metaRef, pagesRef, reportSaveFailure, markOwn]);
  const saveBody = useCallback(async () => {
    await saveBodyOk();
  }, [saveBodyOk]);

  /**
   * Bumped after each chunk write. The page list is a ref, so a written chunk
   * changes nothing React can see; the rail's static slots decode from this.
   */
  const [chunkVersion, setChunkVersion] = useState(0);
  /** Each flowing sheet's source lines, for the host to show; null while paged. */
  const [flowingSheets, setFlowingSheets] = useState<string[] | null>(null);
  /** A paged note shown as one sheet (`deps.seamless`); the save reads the ref. */
  const [seamless, setSeamless] = useState(false);
  const seamlessRef = useRef(false);
  // Read at load only: a new measure (the sheet resized) must not reload the note.
  const rowsOfLineRef = useRef(rowsOfLine);
  rowsOfLineRef.current = rowsOfLine;
  const backupRef = useRef(backup);
  backupRef.current = backup;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The save is late and coalesced: one write after the last stroke settles. */
  const persistRef = useRef<() => Promise<void>>(async () => {});
  /** Run the save; a failure is reported, never dropped (21-18). */
  const runPersist = useCallback(() => {
    persistRef.current().catch(reportSaveFailure);
  }, [reportSaveFailure]);
  /**
   * The save cycle the status bar shows as "saving": opened by the first stroke
   * that arms the debounce, settled when the write it leads to has landed.
   */
  const saveTicket = useRef<((ok: boolean) => void) | null>(null);
  const takeSaveTicket = useCallback(() => {
    const settle = saveTicket.current ?? beginInkSave();
    saveTicket.current = null;
    return settle;
  }, []);
  const scheduleSave = useCallback(() => {
    if (!saveTicket.current) saveTicket.current = beginInkSave();
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      runPersist();
    }, INK_SAVE_DELAY_MS);
  }, [runPersist]);

  /** Write the current page's chunk (a flowing note: every sheet whose ink changed), then the body. */
  const persist = useCallback(async () => {
    const settle = takeSaveTicket();
    const pages = pagesRef.current;
    const current = pages?.[pageIndex];
    if (!pages || !current) {
      settle(false);
      return;
    }
    const write = (async () => {
      let ok = false;
      try {
        const saved = await requestSave();
        const layout = layoutRef.current;
        // A flowing or one-sheet note: the worker holds every sheet as one page (page 0).
        const merged = layout !== null || seamlessRef.current;
        const decision = merged ? decideInkWrite(mergedRecord(pages), saved, 0) : decideInkWrite(current, saved, pageIndex);
        if (merged) {
          if (decision.action !== "none") {
            const sheets = await flowingSheetsFromSave(saved.bytes, pages.length);
            const updatedChunks = new Map<string, Uint8Array | null>();
            for (const [k, page] of pages.entries()) {
              const bytes = sheets[k] ?? null;
              if (sameChunk(page.chunk, bytes)) continue;
              const stored = layout ? await flowingSheetChunk(bytes, k, layout) : bytes;
              if (stored) await chunks.write(noteId, page.chunkId, stored);
              else await chunks.remove(noteId, page.chunkId);
              updatedChunks.set(page.chunkId, bytes);
            }
            if (updatedChunks.size > 0 && noteIdRef.current === noteId) {
              const livePages = pagesRef.current;
              if (livePages) {
                pagesRef.current = livePages.map((page) =>
                  updatedChunks.has(page.chunkId) ? { ...page, chunk: updatedChunks.get(page.chunkId)! } : page,
                );
              }
              setChunkVersion((v) => v + 1);
            }
          }
        } else if (decision.action === "write" && saved.bytes) {
          await chunks.write(noteId, current.chunkId, saved.bytes);
          if (noteIdRef.current === noteId) {
            const livePages = pagesRef.current;
            if (livePages) {
              pagesRef.current = livePages.map((page) =>
                page.chunkId === current.chunkId ? { ...page, chunk: saved.bytes } : page,
              );
            }
            setChunkVersion((v) => v + 1);
          }
        } else if (decision.action === "remove") {
          // The last stroke went: drop the stored page so it does not come back.
          await chunks.remove(noteId, current.chunkId);
          if (noteIdRef.current === noteId) {
            const livePages = pagesRef.current;
            if (livePages) {
              pagesRef.current = livePages.map((page) =>
                page.chunkId === current.chunkId ? { ...page, chunk: null } : page,
              );
            }
            setChunkVersion((v) => v + 1);
          }
        }
        // Unsaved strokes (unreadable page, worker not ready) must not settle ok.
        // Skip saveBodyOk if the host switched to another note while chunk writes ran.
        ok = (noteIdRef.current === noteId ? await saveBodyOk() : true) && decision.ok;
      } catch (err) {
        // A failed chunk write is reported; the status bar stays unsaved.
        reportSaveFailure(err);
      }
      settle(ok);
    })();
    // Registered so whatever reads this note next waits for it (§ink-pending-writes).
    trackInkWrite(noteId, write);
    await write;
  }, [chunks, noteId, pageIndex, requestSave, saveBodyOk, pagesRef, takeSaveTicket, reportSaveFailure]);
  // Moved to a new note's save only after the old note's pending save was flushed (F97-P1-3).
  useLayoutEffect(() => {
    persistRef.current = persist;
  }, [persist]);

  /**
   * Flush a pending save before the page changes or the host goes away.
   *
   * `force` writes even with nothing scheduled: a stroke split at a page
   * edge has posted its `stroke-end` but the worker has not yet answered with
   * `stroke-committed`, so the save it would schedule is not there to flush.
   */
  const flushSave = useCallback((force = false) => {
    if (!saveTimer.current && !force) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    runPersist();
  }, [runPersist]);
  // A layout cleanup runs before the ref above moves on, so a note switch (not only an
  // unmount) writes the pending save into the note it was made on (F97-P1-3).
  useLayoutEffect(() => () => flushSave(), [flushSave, noteId]);

  /** Bumped when the file changed under the open note, so the ink loads again. */
  const [reload, setReload] = useState(0);
  /** The reload whose pages `pagesRef` now holds; the canvas loads its page again when it changes. */
  const [placedReload, setPlacedReload] = useState(0);
  const seenRef = useRef({ noteId, body });
  useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = { noteId, body };
    // A new note loads anyway; only the same note's file changing is news.
    if (body === undefined || noteId !== seen.noteId || body === seen.body) return;
    if (ownBodiesRef.current.includes(body)) return;
    // Another app wrote the note. Its text goes in first, so the pending save
    // flushed here carries it and the edit is never written over.
    const read = readyCore().readInkNoteBody(body);
    metaRef.current = read.meta;
    textPagesRef.current = typedCore().splitInkTextLayer(read.text);
    flushSave();
    setReload((n) => n + 1);
  }, [noteId, body, metaRef, textPagesRef, flushSave]);
  // Closing or quitting the window runs no unmount, so the last strokes inside
  // INK_SAVE_DELAY_MS are written here.
  useEffect(() => {
    const win = typeof window === "undefined" ? undefined : window;
    if (typeof win?.addEventListener !== "function") return;
    const flush = () => flushSave();
    win.addEventListener("pagehide", flush);
    win.addEventListener("beforeunload", flush);
    // Android can kill a backgrounded app with no pagehide.
    const stopHidden = flushWhenHidden(flush);
    // The desktop close waits until the write that flush started has landed.
    const stopHold = holdCloseWhile(() => getInkSaveStatus().pending > 0);
    return () => {
      stopHidden();
      stopHold();
      win.removeEventListener("pagehide", flush);
      win.removeEventListener("beforeunload", flush);
    };
  }, [flushSave]);

  /**
   * Load the sidecar once; a note with nothing written gets one blank page.
   * A load that fails leaves the pages unknown, so nothing is saved (21-17).
   */
  useEffect(() => {
    let live = true;
    setLoadError(null);
    setCanInk(false);
    void awaitInkWrites(noteId)
      .then(async () => {
        const rowsOfLine = rowsOfLineRef.current;
        const backupInk = backupRef.current;
        const save = onSaveRef.current;
        if (rowsOfLine && inkFlowingPages() && backupInk && save) {
          const meta = metaRef.current;
          const bodyOf = (texts: readonly string[]) =>
            readyCore().writeInkNoteBody(meta, typedCore().joinInkTextLayer([...texts]));
          const oldBody = bodyOf(textPagesRef.current);
          const text = await migrateOnce(noteId, () =>
            migrateToFlowingNote(
              chunks,
              noteId,
              meta,
              textPagesRef.current,
              rowsOfLine,
              (old) => backupInk(noteId, oldBody, old),
              (text) => {
                const next = bodyOf([text]);
                markOwn(next);
                return save(next);
              },
            ),
          );
          if (text) textPagesRef.current = text;
        }
        if (rowsOfLine && !inkFlowingPages() && backupInk && save) {
          const meta = metaRef.current;
          const oldBody = readyCore().writeInkNoteBody(meta, typedCore().joinInkTextLayer([...textPagesRef.current]));
          const paged = await migrateOnce(noteId, () =>
            migrateFlowingToPaged(
              chunks,
              noteId,
              meta,
              textPagesRef.current,
              rowsOfLine,
              (old) => backupInk(noteId, oldBody, old),
              (nextMeta, texts) => {
                const next = readyCore().writeInkNoteBody(nextMeta, typedCore().joinInkTextLayer(texts));
                markOwn(next);
                return save(next);
              },
            ),
          );
          if (paged) {
            metaRef.current = paged.meta;
            textPagesRef.current = paged.textPages;
          }
        }
        const flowing =
          rowsOfLine && inkFlowingPages()
            ? await loadFlowingNote(chunks, noteId, metaRef.current, textPagesRef.current, rowsOfLine)
            : null;
        return flowing ?? { pages: await guardFlowChunks(await loadInkPages(chunks, noteId, metaRef.current)), layout: null };
      })
      .then(({ pages, layout }) => {
        if (!live) return;
        layoutRef.current = layout;
        setFlowingSheets(layout?.sheets ?? null);
        const one =
          oneSheet &&
          !layout &&
          !pages.some((page) => page.unreadable) &&
          !textPagesRef.current.some((text) => typedCore().inkPageBackground(text));
        if (one) trimBlankTail(pages, textPagesRef.current);
        // A body writes no text for blank pages at its end: give each page one, so a
        // page's text is never written past a gap.
        while (!layout && textPagesRef.current.length < pages.length) textPagesRef.current.push("");
        seamlessRef.current = one;
        setSeamless(one);
        pagesRef.current = pages;
        setPlacedReload(reload);
        setPageCount(pages.length);
        setPageIndex((index) => Math.min(index, pages.length - 1));
        setCanInk(true);
        if (pages.some((page) => page.unreadable)) setLoadError(INK_PAGES_UNREADABLE);
      })
      .catch((err: unknown) => {
        logToApp({ level: "error", source: "ink", message: `Could not load the ink of ${noteId}`, detail: String(err) });
        if (live) setLoadError(err instanceof InkNoFolderError ? INK_NEEDS_FOLDER : INK_LOAD_FAILED);
      });
    return () => {
      live = false;
    };
  }, [chunks, noteId, metaRef, pagesRef, textPagesRef, setPageCount, setPageIndex, markOwn, reload, oneSheet]);

  /**
   * Back to pages, before a page gets an image: the one sheet draws only the
   * first page's. Its ink is saved into the pages first, so the canvas loads
   * each page from what the one sheet held.
   */
  const leaveSeamless = useCallback(async () => {
    if (!seamlessRef.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    await persistRef.current().catch(reportSaveFailure);
    seamlessRef.current = false;
    setSeamless(false);
  }, [reportSaveFailure]);

  /**
   * A new blank page after the last, in the note's order, and the index it
   * landed at.
   *
   * The index is returned rather than read back from `pageIndex` because
   * `setPageIndex` has not been applied when the caller continues: a caller
   * that means to fill the new page has to name it.
   */
  /** One blank page, with its text page, after the last (21-11). */
  const pushBlankPage = useCallback(
    (pages: InkStoredPage[]) => {
      pages.push({ chunkId: typedCore().nextInkChunkId(pages.map((page) => page.chunkId)), chunk: null, paper: metaRef.current.paper });
      // A flowing note keeps its text on one page: a text page here would write a page marker.
      // Text already ahead of the ink (more page markers than ink pages) gets none either:
      // the text flow asks for a page per text page, so one more each time never catches up.
      if (!layoutRef.current && textPagesRef.current.length < pages.length) textPagesRef.current.push("");
    },
    [metaRef, textPagesRef],
  );

  const appendPage = useCallback((): number => {
    const pages = pagesRef.current;
    if (!pages) return Math.max(0, pageCount - 1);
    flushSave();
    pushBlankPage(pages);
    setPageCount(pages.length);
    setPageIndex(pages.length - 1);
    return pages.length - 1;
  }, [flushSave, pageCount, pagesRef, pushBlankPage, setPageCount, setPageIndex]);

  /**
   * Blank pages after the last until the note has `count`, staying put.
   *
   * The text flow (§ink-text-flow) is what asks: text that runs past the last
   * page is shown on pages the note does not have yet, and a page the reader
   * can see is a page the pen can land on, so it is made real.
   */
  const ensurePageCount = useCallback(
    (count: number) => {
      const pages = pagesRef.current;
      if (!pages || pages.length >= count) return;
      while (pages.length < count) pushBlankPage(pages);
      setPageCount(pages.length);
      void saveBody();
    },
    [pagesRef, pushBlankPage, saveBody, setPageCount],
  );

  /** A new blank page after the last, in the note's order. */
  const onAddPage = useCallback(() => {
    appendPage();
    void saveBody();
  }, [appendPage, saveBody]);

  /** Go to a page by number, clamped to the pages the note actually has. */
  const goToPage = useCallback(
    (index: number) => {
      flushSave();
      setPageIndex(Math.max(0, Math.min(index, pageCount - 1)));
    },
    [flushSave, pageCount, setPageIndex],
  );

  return {
    noteBody,
    saveBody,
    scheduleSave,
    flushSave,
    chunkVersion,
    /** Bumped when an outside edit reloads the ink, so the canvas loads its page again. */
    reload: placedReload,
    appendPage,
    ensurePageCount,
    onAddPage,
    goToPage,
    loadError,
    canInk,
    flowingSheets,
    seamless,
    leaveSeamless,
  };
}
