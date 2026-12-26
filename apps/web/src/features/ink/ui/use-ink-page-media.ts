"use client";

/**
 * Page media: the images a page holds, in the two ways it holds them.
 *
 * A page's *background* is the page: a PDF page raster or a photo laid on the
 * whole sheet, named on the page's first text-layer line and mirrored in the
 * chunk header (§4.8). A page's *figures* are content on it: any number of
 * placed images, moved and resized by hand (§figure). Both arrive by the same
 * three doors — the bar's buttons, a drop on the sheet, a paste — and both
 * upload through the vault's attachments, which is what makes the body's
 * attachment index their name.
 *
 * The flows are async in a way a callback has to survive: an upload resolves
 * after the page it was for may have been left, so every write asks the live
 * page index rather than closing over its own.
 */

import type { FigureClip } from "@weaveforge/wasm";
import { useCallback, useEffect, useRef, useState } from "react";
import { fromWasmFigure, readyCore, typedCore } from "@/lib/rust-core";
import { errorMessage, INK_A4_WIDTH, INK_A4_HEIGHT, encodeInkChunk, type FigureGeometry, type InkNoteMeta } from "@weaveforge/core";

import { availableInkChunkCodec } from "../application/parts-1";
import type { InkStoredPage } from "../application/parts-1";
import { pdfPageCount } from "../application/parts-3";
import {
  figureImageFromFile,
  imageFileFromClipboard,
  imageSize,
  isPageSource,
  isPdf,
  pageBackgroundFromFile,
  pageChunkWithBackground,
  pdfPageBackgrounds,
} from "../application/parts-2";
import { figureBoxForImage } from "./ink-figures";
import { isStrokeClipHtml } from "./ink-stroke-clip";

/** How a page's media gets written; the host owns the sidecar and the saves. */
export interface InkPageMediaDeps {
  noteId: string;
  /** The sidecar: a page's chunk is written here. */
  chunks: {
    write(noteId: string, chunkId: string, bytes: Uint8Array): Promise<void>;
  };
  /** The vault's attachments, where every image is uploaded. */
  assets: {
    upload(ownerId: string, blob: Blob, ext: string): Promise<string>;
    fetchBlob(path: string): Promise<Blob>;
  };
  /** The pages, as the host holds them; mutated by an inserted page. */
  pagesRef: { current: InkStoredPage[] | null };
  /** The note's header, for the pages and the paper an inserted page takes. */
  metaRef: { current: InkNoteMeta };
  /** The pages' text layers, where a background or a figure is named. */
  textPagesRef: { current: string[] };
  /** The live page index: a flow may finish on another page than it began. */
  pageIndexRef: { current: number };
  /** The current page's size, for a figure's first box. */
  pageSize: { width: number; height: number };
  /** The whole body, because the attachment index counts its `vault:` refs. */
  noteBody: () => string;
  /** The body, saved. */
  saveBody: () => Promise<void>;
  /** Flush a pending stroke save before a page change. */
  flushSave: () => void;
  /** The late, coalesced save. */
  scheduleSave: () => void;
  /** The figures on the current page, replaced by an add or a remove. */
  onFiguresChange: (next: readonly FigureGeometry[]) => void;
  figuresRef: { current: readonly FigureGeometry[] };
  /** Open a figure's controls, by index: a pasted figure comes selected. */
  selectFigure?: (index: number) => void;
  /** Where a message for the text column goes. */
  setUnavailable: (message: string | null) => void;
  /** Tell the worker the decoded background bitmap and its attachment index. */
  onBackgroundReady: (image: ImageBitmap, index: number) => void;
  /** Take the worker's background off, after the chunk stopped naming one. */
  onBackgroundCleared: () => void;
  /** A page was appended: the host's page count and page index follow it. */
  onPageAppended: (count: number) => void;
  /** Show the note as pages again, its ink saved first: a page image needs its own page. */
  leaveSeamless?: () => Promise<void>;
  /**
   * The pane, for the paste door: a paste goes to the focused element and
   * the pane is what takes focus, so a paste is only ours when it did.
   */
  wrapRef: { current: HTMLDivElement | null };
}

/** What the host needs back: the flows' state and their doors. */
export interface InkPageMedia {
  /** True while an upload or a raster is in flight, so the bar can say so. */
  inserting: boolean;
  /** The current page's background attachment, for the bar's two buttons. */
  backgroundPath: string | null;
  setBackgroundPath: (path: string | null) => void;
  /** A question the picker is asking, if it is asking one. */
  pageAsk: { count: number; resolve: (pages: number[] | null) => void } | null;
  answerPdfPages: (pages: number[] | null) => void;
  onSetPageBackground: (file: File, targetPageIndex?: number) => Promise<void>;
  onRemovePageBackground: (targetPageIndex?: number) => Promise<void>;
  onAddFigure: (file: File, at?: { x: number; y: number }) => Promise<void>;
  onInsertPage: (file: File) => Promise<void>;
}

export function useInkPageMedia(deps: InkPageMediaDeps): InkPageMedia {
  const [inserting, setInserting] = useState(false);
  const [backgroundPath, setBackgroundPath] = useState<string | null>(null);
  const [pageAsk, setPageAsk] = useState<{
    count: number;
    resolve: (pages: number[] | null) => void;
  } | null>(null);
  const depsRef = useRef(deps);
  depsRef.current = deps;

  /**
   * Write a page's chunk with its background index, strokes and lines kept
   * (§4.8). The text layer says which attachment a page shows; the chunk
   * header mirrors it for a reader that has only the sidecar.
   */
  const writePageBackgroundChunk = useCallback(
    async (targetIndex: number, background: number, expectedNoteId?: string, expectedChunkId?: string) => {
      const live = depsRef.current;
      if (expectedNoteId !== undefined && live.noteId !== expectedNoteId) return;
      const pages = live.pagesRef.current;
      const resolvedIndex =
        expectedChunkId !== undefined
          ? (pages?.findIndex((p) => p.chunkId === expectedChunkId) ?? -1)
          : targetIndex;
      const target = resolvedIndex >= 0 ? pages?.[resolvedIndex] : undefined;
      if (!pages || !target) return;
      const bytes = await pageChunkWithBackground(target.chunk, {
        background,
        paper: target.paper,
        // A page with no chunk yet is a blank one on this sheet; the sheet in
        // front of the user is the honest answer for the page in front of them.
        size:
          resolvedIndex === live.pageIndexRef.current
            ? { width: live.pageSize.width, height: live.pageSize.height }
            : undefined,
        codec: availableInkChunkCodec(),
      });
      if (expectedNoteId !== undefined && depsRef.current.noteId !== expectedNoteId) return;
      await depsRef.current.chunks.write(depsRef.current.noteId, target.chunkId, bytes);
      if (expectedNoteId !== undefined && depsRef.current.noteId !== expectedNoteId) return;
      const currentPages = depsRef.current.pagesRef.current;
      if (currentPages) {
        depsRef.current.pagesRef.current = currentPages.map((page) =>
          page.chunkId === target.chunkId ? { ...page, chunk: bytes } : page,
        );
      }
    },
    [],
  );

  /**
   * Which pages of a multi-page PDF to use, as a promise. The app's own
   * dialog, not `window.prompt`: the system one ignores the theme and covers
   * the page it is asking about on a phone. The answer is a list — "all", or
   * "1,3-5" — so a whole paper can come over as its own pages in one ask;
   * `null` is the dismissal, which every caller treats as "do nothing".
   */
  const askPdfPages = useCallback(
    (count: number) =>
      new Promise<number[] | null>((resolve) => setPageAsk({ count, resolve })),
    [],
  );
  /** The answer to the picker's question, and the code waiting on it. */
  const answerPdfPages = useCallback(
    (pages: number[] | null) => {
      const ask = pageAsk;
      setPageAsk(null);
      ask?.resolve(pages);
    },
    [pageAsk],
  );

  /**
   * Put an image on a page (§4.8): the page in front of the user unless one
   * is named. The file is laid on the A4 sheet, uploaded as this note's
   * attachment, named on that page's first text-layer line, and its index
   * written into the page's chunk header. An image on a page that already has
   * one replaces it, which is why the bar asks before calling this.
   */
  const onSetPageBackground = useCallback(
    async (file: File, targetPageIndex?: number) => {
      const startDeps = depsRef.current;
      const pages = startDeps.pagesRef.current;
      if (!pages || inserting) return;
      if (!isPageSource(file)) {
        startDeps.setUnavailable(`${file.name} is not a PDF or an image.`);
        return;
      }
      const startNoteId = startDeps.noteId;
      const target = Math.max(
        0,
        Math.min(targetPageIndex ?? startDeps.pageIndexRef.current, pages.length - 1),
      );
      const targetChunkId = pages[target]?.chunkId;
      if (!targetChunkId) return;
      setInserting(true);
      try {
        await startDeps.leaveSeamless?.();
        if (depsRef.current.noteId !== startNoteId) return;
        let number = 1;
        if (isPdf(file)) {
          const count = await pdfPageCount(await file.arrayBuffer());
          if (depsRef.current.noteId !== startNoteId) return;
          if (count > 1) {
            const answer = await askPdfPages(count);
            if (depsRef.current.noteId !== startNoteId) return;
            // A page image is one page: the first of what was asked, because a
            // caller that answered a list here was reaching for "insert pages",
            // not "add an image" — and a dismissal stops the flow.
            if (answer === null || answer.length === 0) return;
            number = answer[0]!;
          }
        }
        const png = await pageBackgroundFromFile(file, number);
        if (depsRef.current.noteId !== startNoteId) return;
        const path = await depsRef.current.assets.upload(startNoteId, png, "png");
        if (depsRef.current.noteId !== startNoteId) return;
        const live = depsRef.current;
        const liveTarget = live.pagesRef.current?.findIndex((p) => p.chunkId === targetChunkId) ?? -1;
        if (liveTarget < 0) return;
        // The text layer first: the body is what the attachment index counts.
        live.textPagesRef.current = live.textPagesRef.current.map((text, index) =>
          index === liveTarget ? typedCore().withInkPageBackground(text, path) : text,
        );
        const background = typedCore().inkAttachmentIndex(live.noteBody(), path);
        await writePageBackgroundChunk(liveTarget, background, startNoteId, targetChunkId);
        if (depsRef.current.noteId !== startNoteId) return;
        // The page the work was for is still the one on screen, whichever page
        // the user was on when the click started: a page made for a new image
        // is being looked at by now and has to be told, because nothing else
        // will — the page-change effect read this page's text layer before this
        // write got to it, so it saw a page with no image on it.
        if (liveTarget === depsRef.current.pageIndexRef.current) {
          // The worker draws it now, and is told the index so the next save —
          // the first stroke over the image — writes the same mirror back.
          const image = await createImageBitmap(png);
          if (depsRef.current.noteId !== startNoteId) {
            image.close?.();
            return;
          }
          if (liveTarget === depsRef.current.pageIndexRef.current) {
            depsRef.current.onBackgroundReady(image, background);
            setBackgroundPath(path);
          } else {
            image.close?.();
          }
        }
        depsRef.current.scheduleSave();
      } catch (error) {
        if (depsRef.current.noteId === startNoteId) {
          depsRef.current.setUnavailable(
            `The image could not be added: ${errorMessage(error)}`,
          );
        }
      } finally {
        setInserting(false);
      }
    },
    [askPdfPages, inserting, writePageBackgroundChunk],
  );

  /** Take a page's image off, in the text layer and in the chunk (§4.8). */
  const onRemovePageBackground = useCallback(
    async (targetPageIndex?: number) => {
      const live = depsRef.current;
      const pages = live.pagesRef.current;
      if (!pages) return;
      const startNoteId = live.noteId;
      const target = Math.max(
        0,
        Math.min(targetPageIndex ?? live.pageIndexRef.current, pages.length - 1),
      );
      const targetChunkId = pages[target]?.chunkId;
      if (!targetChunkId) return;
      if (!typedCore().inkPageBackground(live.textPagesRef.current[target] ?? "")) return;
      live.textPagesRef.current = live.textPagesRef.current.map((text, index) =>
        index === target ? typedCore().withInkPageBackground(text, null) : text,
      );
      try {
        await writePageBackgroundChunk(target, 0, startNoteId, targetChunkId);
      } catch (error) {
        // Shown, not an unhandled rejection (F97-P2-31). The text layer already
        // dropped the image, so the save below still records the removal.
        depsRef.current.setUnavailable(`The page image could not be removed: ${errorMessage(error)}`);
      }
      if (depsRef.current.noteId !== startNoteId) return;
      // Only if the reader is still on that page: the chunk write above is an
      // await, so the page losing its image may be behind them by now.
      if (target === depsRef.current.pageIndexRef.current) {
        depsRef.current.onBackgroundCleared();
        setBackgroundPath(null);
      }
      depsRef.current.scheduleSave();
    },
    [writePageBackgroundChunk],
  );

  /**
   * Add a figure to page `target`, placed by `place` against the figures
   * already there. An upload is an await the reader can turn the page during,
   * so the live page is not assumed: when `target` is no longer live, the
   * figure goes straight into that page's block. True when it went live.
   */
  const addFigureToPage = useCallback(
    (
      target: number,
      place: (onPage: readonly FigureGeometry[]) => FigureGeometry,
    ): boolean => {
      const live = depsRef.current;
      if (target === live.pageIndexRef.current) {
        const onPage = live.figuresRef.current;
        live.onFiguresChange([...onPage, place(onPage)]);
        return true;
      }
      const there = live.textPagesRef.current[target] ?? "";
      const onPage = typedCore().inkPageFigures(there);
      const updated = typedCore().withInkPageFigures(there, [...onPage, place(onPage)]);
      live.textPagesRef.current = live.textPagesRef.current.map((text, index) =>
        index === target ? updated : text,
      );
      live.scheduleSave();
      return false;
    },
    [],
  );

  /**
   * Put an image on the page as a figure: a placed box, not the page's
   * background. Any number may sit on one page — that is the point — and the
   * first box is the image at its own size, at most half the page, centred:
   * the drop or the paste lands wherever the pointer was, and the bar's
   * button lands in the middle. A PDF still goes to the background, because a
   * PDF's raster *is* a page; an image is content on one.
   */
  const onAddFigure = useCallback(
    async (file: File, at?: { x: number; y: number }) => {
      if (isPdf(file)) {
        void onSetPageBackground(file);
        return;
      }
      if (!isPageSource(file)) {
        deps.setUnavailable(`${file.name} is not a PDF or an image.`);
        return;
      }
      const target = deps.pageIndexRef.current;
      setInserting(true);
      try {
        const [attachment, size] = await Promise.all([
          figureImageFromFile(file),
          imageSize(file),
        ]);
        // The extension follows the bytes: WebP where the browser made one,
        // PNG where it answered with one, never a name the bytes contradict.
        const path = await deps.assets.upload(
          deps.noteId,
          attachment.blob,
          attachment.ext,
        );
        const box = figureBoxForImage(
          size,
          at ?? { x: deps.pageSize.width / 2, y: deps.pageSize.height / 2 },
          deps.pageSize,
        );
        let index = 0;
        const live = addFigureToPage(target, (onPage) => {
          index = onPage.length;
          return { ...box, path };
        });
        // Selected, so the new picture can be moved or sized at once.
        if (live) deps.selectFigure?.(index);
      } catch (error) {
        deps.setUnavailable(
          `The image could not be added: ${errorMessage(error)}`,
        );
      } finally {
        setInserting(false);
      }
    },
    [addFigureToPage, deps, onSetPageBackground],
  );

  const pasteFigure = useCallback(
    async (clip: FigureClip) => {
      const target = deps.pageIndexRef.current;
      let { path } = clip.figure;
      if (clip.noteId !== deps.noteId) {
        setInserting(true);
        try {
          const blob = await deps.assets.fetchBlob(path);
          const ext = path.split(".").pop() || "png";
          path = await deps.assets.upload(deps.noteId, blob, ext);
        } catch (error) {
          deps.setUnavailable(
            `The figure could not be pasted: ${errorMessage(error)}`,
          );
          return;
        } finally {
          setInserting(false);
        }
      }
      let index = 0;
      const live = addFigureToPage(target, (onPage) => {
        index = onPage.length;
        return fromWasmFigure(readyCore().pastedFigurePlace({ ...clip.figure, path }, onPage, deps.pageSize));
      });
      if (live) deps.selectFigure?.(index);
    },
    [addFigureToPage, deps],
  );

  /**
   * A pasted screenshot (§4.8).
   *
   * The listener is on the window because a `paste` goes to the focused element
   * and a canvas does not take focus; the wrap is what takes it, on a
   * pointer-down, which is also what keeps a paste aimed at the note editor
   * away from here — text pasted there carries no image item, and the active
   * element is not inside this pane. A field inside this pane — a correction in
   * the text column — is the user pasting *text*, and keeps its own paste.
   *
   * An image pastes as a figure: a pasted screenshot is content on the page,
   * not the page, and a page may already have figures worth keeping.
   *
   * The host builds `deps` afresh each render, so the listener reads the
   * latest flows through a ref and is bound once per mount.
   */
  const pasteRef = useRef({ deps, onAddFigure, pasteFigure });
  pasteRef.current = { deps, onAddFigure, pasteFigure };
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const { deps, onAddFigure, pasteFigure } = pasteRef.current;
      if (typedCore().isEditableReaderTarget(event.target)) return;
      const wrap = deps.wrapRef.current;
      if (!wrap || !wrap.contains(document.activeElement)) return;
      // A figure copied from a note (§figure-clipboard) comes back as itself,
      // box and crop. In the note that owns its attachment it shows the same
      // one; in another note the bytes are uploaded again, as this note's own.
      const clip = readyCore().parseFigureClip(event.clipboardData?.getData("text/plain"));
      if (clip) {
        event.preventDefault();
        void pasteFigure(clip);
        return;
      }
      // Copied strokes carry a picture too; the lasso's paste takes them as strokes.
      if (isStrokeClipHtml(event.clipboardData?.getData("text/html"))) return;
      const file = imageFileFromClipboard(event.clipboardData);
      if (!file) return;
      event.preventDefault();
      void onAddFigure(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  /**
   * A PDF's pages or an image as new pages (§4.8): each one laid on an A4
   * sheet (a PDF page rasterised with the reader's pdf.js), uploaded to the
   * vault as this note's attachment, named on that page's first text-layer
   * line, mirrored in its chunk header as the attachment index. Every page
   * becomes a page of its own, in the order the pages were asked for — "all",
   * or a list like "1,3-5" — so a whole paper comes over in one ask. Each
   * page is A4 whatever the source's shape, so the note prints as drawn.
   */
  const onInsertPage = useCallback(
    async (file: File) => {
      const startDeps = depsRef.current;
      if (!startDeps.pagesRef.current || inserting) return;
      if (!isPageSource(file)) {
        startDeps.setUnavailable(`${file.name} is not a PDF or an image.`);
        return;
      }
      const startNoteId = startDeps.noteId;
      setInserting(true);
      try {
        await startDeps.leaveSeamless?.();
        if (depsRef.current.noteId !== startNoteId) return;
        let numbers = [1];
        const bytes = isPdf(file) ? await file.arrayBuffer() : null;
        if (depsRef.current.noteId !== startNoteId) return;
        if (bytes) {
          const count = await pdfPageCount(bytes);
          if (depsRef.current.noteId !== startNoteId) return;
          if (count > 1) {
            const answer = await askPdfPages(count);
            if (depsRef.current.noteId !== startNoteId) return;
            if (answer === null || answer.length === 0) return;
            numbers = answer;
          }
        }
        // One page per import: rasterised, uploaded, its own chunk and its own
        // first text-layer line. The attachment index counts the body, so the
        // text layer grows before each index is read — which is what makes a
        // later page's index different from an earlier one's.
        const size = typedCore().clampInkPageSize(INK_A4_WIDTH, INK_A4_HEIGHT);
        const backgrounds = bytes
          ? pdfPageBackgrounds(bytes, numbers)
          : (async function* () {
              yield await pageBackgroundFromFile(file);
            })();
        for await (const png of backgrounds) {
          if (depsRef.current.noteId !== startNoteId) return;
          const path = await depsRef.current.assets.upload(startNoteId, png, "png");
          if (depsRef.current.noteId !== startNoteId) return;
          const live = depsRef.current;
          const curPages = live.pagesRef.current;
          if (!curPages) return;
          const text = typedCore().withInkPageBackground("", path);
          const nextTextPages = [...live.textPagesRef.current, text];
          const body = readyCore().writeInkNoteBody(
            live.metaRef.current,
            typedCore().joinInkTextLayer(nextTextPages),
          );
          const chunkId = typedCore().nextInkChunkId(curPages.map((page) => page.chunkId));
          const chunk = await encodeInkChunk({
            ...typedCore().blankInkPage(live.metaRef.current.paper),
            width: size.width,
            height: size.height,
            background: typedCore().inkAttachmentIndex(body, path),
          });
          if (depsRef.current.noteId !== startNoteId) return;
          await depsRef.current.chunks.write(startNoteId, chunkId, chunk);
          if (depsRef.current.noteId !== startNoteId) return;
          depsRef.current.flushSave();
          const afterFlush = depsRef.current;
          if (afterFlush.noteId !== startNoteId) return;
          const freshPages = afterFlush.pagesRef.current;
          if (!freshPages) return;
          const nextPages = [...freshPages, { chunkId, chunk, paper: afterFlush.metaRef.current.paper }];
          afterFlush.pagesRef.current = nextPages;
          afterFlush.textPagesRef.current = [...afterFlush.textPagesRef.current, text];
          afterFlush.onPageAppended(nextPages.length);
          void afterFlush.saveBody();
        }
      } catch (error) {
        if (depsRef.current.noteId === startNoteId) {
          depsRef.current.setUnavailable(
            `The page could not be inserted: ${errorMessage(error)}`,
          );
        }
      } finally {
        setInserting(false);
      }
    },
    [askPdfPages, inserting],
  );

  return {
    inserting,
    backgroundPath,
    setBackgroundPath,
    pageAsk,
    answerPdfPages,
    onSetPageBackground,
    onRemovePageBackground,
    onAddFigure,
    onInsertPage,
  };
}
