"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import { getContainer } from "@/bootstrap";
import { readyCore } from "@/lib/rust-core";
import { flushWhenHidden, holdCloseWhile } from "@/lib/desktop/close-flush";
import { formatError } from "@/lib/format-error";
import { downloadBlob } from "@/lib/parts";
import { isTextEntry } from "./use-space-held";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useBlobObjectUrls, type BlobFetchers } from "@/lib/hooks/use-blob-object-urls";
import { Button } from "@/components/button";
import { OptionButton } from "@/components/controls";
import { Modal, ModalActions } from "@/components/modal";
import { InkHost, type InkHostDeps } from "@/features/ink/host";
import { makeNode, parseCanvasFile, pictureOf, type CanvasFile } from "../application/canvas-doc";
import { addNode, moveItems, removeItems } from "../application/freeform-edit";
import { pictureSize, placeText, type Size } from "../application/freeform-geometry";
import { BOARD_SIZE, canvasPointAt, migrateCanvasInk, settlingChunks } from "../application/canvas-board";
import { canRedo, canUndo, createHistory, record, redo, undo, type History } from "../application/canvas-history";
import { CanvasSaver } from "../application/canvas-save";
import { canvasKeyAction, focusesOnPress } from "../application/canvas-keys";
import { emptyUndoOrder, syncSteps, takeStep } from "../application/canvas-undo-order";
import { CanvasBoardLayer, type CanvasBoardActions } from "./canvas-board-layer";
import { canvasMoreSections } from "./canvas-bar";
import { loadNaturalSize, type CanvasImages } from "../application/canvas-images";
import { exportDrawing, importDrawing } from "../application/excalidraw-transfer";

export interface CanvasEditorProps {
  /** The canvas's path, which names its ink folder (`<path>.ink/`). */
  path: string;
  /** The canvas note's body: JSON Canvas text. */
  body: string;
  /**
   * Writes the body through the note's normal save path. `base` is the body
   * the change was built on, for the store's merge; it may resolve the body stored.
   */
  onSave: (body: string, base: string | undefined) => unknown;
  /** Paths a file node can point to, offered while typing one. */
  filePaths: readonly string[];
  /** Opens what a file node points to; false when nothing matches. */
  onOpenFile: (path: string) => boolean;
  /** This page's picture store, memoised by the caller per page. */
  images: CanvasImages;
}

interface Point {
  x: number;
  y: number;
}

const EMPTY_FILE: CanvasFile = { nodes: [], edges: [] };
const CARD_SIZE: Size = { width: 320, height: 120 };
const GROUP_SIZE: Size = { width: 320, height: 200 };

function isImage(file: File): boolean {
  return file.type.startsWith("image/");
}

function sameRecords(a: readonly Record<string, unknown>[], b: readonly Record<string, unknown>[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left === right) continue;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
      const lv = left[key];
      const rv = right[key];
      if (lv === rv) continue;
      if (typeof lv === "object" && lv !== null && typeof rv === "object" && rv !== null) {
        if (JSON.stringify(lv) !== JSON.stringify(rv)) return false;
      } else {
        return false;
      }
    }
  }
  return true;
}

function sameCanvasFile(a: CanvasFile, b: CanvasFile): boolean {
  if (a === b) return true;
  return (
    sameRecords(a.nodes as unknown as readonly Record<string, unknown>[], b.nodes as unknown as readonly Record<string, unknown>[]) &&
    sameRecords(a.edges as unknown as readonly Record<string, unknown>[], b.edges as unknown as readonly Record<string, unknown>[])
  );
}

/** Resolves once React has committed what was just set and run the cleanups it brought. */
const afterCommit = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/**
 * A freeform page: the ink page's own board (pen, eraser, lasso, pan and
 * zoom) with text boxes, pictures, links, notes and groups as cards over it.
 * Cards save themselves through `onSave` into the `.canvas`; strokes save in
 * the board's ink folder. A body that is not a canvas is shown as an error
 * and never overwritten.
 */
export default function CanvasEditor({ path, body, onSave, filePaths, onOpenFile, images }: CanvasEditorProps) {
  const [initial] = useState(() => {
    try {
      return { file: parseCanvasFile(body), error: null as string | null };
    } catch (err) {
      return { file: EMPTY_FILE, error: formatError(err) };
    }
  });
  // A load error means the body is not a canvas: the editor halts and never saves over it.
  const [loadError, setLoadError] = useState<string | null>(initial.error);
  // A failed write is shown but does not halt: the edit stays pending and saves on the next change or flush.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pictureError, setPictureError] = useState<string | null>(null);
  /** What the last Excalidraw import or export could not do, or the details it could not carry. */
  const [transferNote, setTransferNote] = useState<string | null>(null);
  const drawingInputRef = useRef<HTMLInputElement>(null);
  const [hist, setHist] = useState<History<CanvasFile>>(() => createHistory(initial.file));
  const file = hist.present;
  // The body never parsed and nothing valid has replaced it: show the error card, with no board.
  const broken = loadError !== null && file === initial.file;
  const fileRef = useRef(file);
  fileRef.current = file;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const screenActive = useScreenActive();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [focusWithin, setFocusWithin] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // The file as it was when a text or label edit began: one history entry covers the whole edit.
  const editBaseRef = useRef<CanvasFile | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [filePath, setFilePath] = useState("");
  const [fileCursor, setFileCursor] = useState(-1);
  const [url, setUrl] = useState("");
  const [adding, setAdding] = useState<"file" | "link" | null>(null);
  /** The board's chunk store, whose writes an import can wait for. */
  const inkDeps = useMemo(() => {
    const ink = getContainer().ink;
    // The facade is a class: its getters and methods do not survive a spread.
    return {
      chunks: settlingChunks(ink.chunks),
      assets: ink.assets,
      recogniser: () => ink.recogniser(),
      hints: () => ink.hints(),
      haptics: () => ink.haptics(),
      backup: ink.backup,
    } satisfies InkHostDeps;
  }, []);
  /** The board mounts once old `wfInk` strokes have moved into its folder. */
  const [inkReady, setInkReady] = useState(false);
  const migrationStartedRef = useRef(false);
  /** The board's scale (CSS px per board unit), for the canvas point under the pointer. */
  const scaleRef = useRef(1);
  /** Which log, cards or ink, holds each undo and redo step, newest last. */
  const orderRef = useRef(emptyUndoOrder());
  /** Whether the ink page has a step to undo and to redo, from its last count. */
  const inkCanRef = useRef({ undo: false, redo: false });
  const inkSteps = useCallback((undo: number, redo: number) => {
    orderRef.current = syncSteps(orderRef.current, "ink", undo, redo);
    inkCanRef.current = { undo: undo > 0, redo: redo > 0 };
  }, []);

  // Puts a body from the store on screen.
  const show = useCallback((text: string) => {
    try {
      const next = parseCanvasFile(text);
      editBaseRef.current = null;
      setHist(createHistory(next));
      setSelected(new Set());
      setEditingId(null);
      setLoadError(null);
    } catch (err) {
      setLoadError(formatError(err));
    }
  }, [setSelected]);
  const [saver] = useState(
    () =>
      new CanvasSaver({
        loaded: body,
        write: (text, base) => onSaveRef.current(text, base),
        onError: (err) => setSaveError(formatError(err)),
        onSaved: () => setSaveError(null),
        onStored: show,
      }),
  );
  const readText = useCallback(() => readyCore().normalizeCanvasText(JSON.stringify(fileRef.current)), []);

  const issues = useMemo(() => {
    try {
      return loadError ? [] : readyCore().validateCanvasText(body);
    } catch {
      return [];
    }
  }, [body, loadError]);

  // The body changed outside this editor (another device, an import): show it.
  // Our own saves echo back through here and are left alone. While a change of
  // ours is unsaved, theirs waits: our write names its base, the store merges
  // (or keeps a conflict copy) and the saver shows the result.
  useEffect(() => {
    if (saver.receive(body)) show(body);
  }, [body, saver, show]);

  // Save a moment after the last change. A broken body is never saved over.
  useEffect(() => {
    if (loadError) {
      saver.halt();
      return;
    }
    saver.resume();
    saver.touch(readText);
  }, [file, loadError, saver, readText]);
  // Leaving mid-wait still saves: closing the tab, navigating away, unmounting.
  useEffect(() => {
    const save = () => saver.flush(readText);
    window.addEventListener("pagehide", save, { passive: true });
    window.addEventListener("beforeunload", save, { passive: true });
    // Android can kill a backgrounded app with no pagehide.
    const stopHidden = flushWhenHidden(save);
    // The desktop close waits until that write has landed.
    const stopHold = holdCloseWhile(() => saver.busy());
    return () => {
      stopHidden();
      stopHold();
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
      // The last change gets one write; no retry or banner outlives the editor.
      saver.flush(readText);
      saver.dispose();
    };
  }, [saver, readText]);

  // Pictures: the file node's path is the vault prefix plus the stored path.
  const prefix = readyCore().vaultImagePrefix();
  const picturePaths = useMemo(
    () => file.nodes.flatMap((node) => {
      const path = pictureOf(node, prefix);
      return path ? [path] : [];
    }),
    [file.nodes, prefix],
  );
  const fetchers = useMemo<BlobFetchers>(() => ({ fetchOne: (path) => images.fetch(path) }), [images]);
  const pictureUrls = useBlobObjectUrls(picturePaths, fetchers);

  /** Selection without ids that no longer exist (after undo or a remote change). */
  const live = useMemo(() => {
    const ids = new Set(file.nodes.map((node) => node.id));
    return new Set([...selected].filter((id) => ids.has(id)));
  }, [file, selected]);

  // One history entry per edit: `record` for discrete changes, `preview` while a gesture or typing changes the
  // page without an entry, and `commit` to close a gesture with the file it started from.
  const edit = useCallback((change: (f: CanvasFile) => CanvasFile) => setHist((h) => record(h, change(h.present))), []);
  const preview = useCallback((change: (f: CanvasFile) => CanvasFile) => {
    setHist((h) => {
      const next = change(h.present);
      return next === h.present ? h : { ...h, present: next };
    });
  }, []);
  const commit = useCallback((base: CanvasFile) => {
    setHist((h) => {
      if (sameCanvasFile(base, h.present)) return h.present === base ? h : { ...h, present: base };
      return record({ ...h, present: base }, h.present);
    });
  }, []);

  const beginEdit = useCallback((id: string) => {
    if (editBaseRef.current === null) editBaseRef.current = fileRef.current;
    setEditingId(id);
  }, []);
  const endEdit = useCallback(() => {
    const base = editBaseRef.current;
    editBaseRef.current = null;
    setEditingId(null);
    if (base) commit(base);
  }, [commit]);

  useEffect(() => {
    orderRef.current = syncSteps(orderRef.current, "card", hist.past.length, hist.future.length);
  }, [hist.past.length, hist.future.length]);
  /** Whether the next undo or redo is the cards' step: theirs is the newest, or the ink has none. */
  const cardsTake = useCallback(
    (direction: "undo" | "redo") =>
      takeStep(orderRef.current, direction, {
        card: direction === "undo" ? canUndo(hist) : canRedo(hist),
        ink: inkCanRef.current[direction],
      }) === "card",
    [hist],
  );

  /** Puts a new text box at `box`, open for typing. */
  const createText = (box: Point & Size) => {
    const raw = makeNode("text", { x: box.x, y: box.y }, { width: box.width, height: box.height });
    if (editBaseRef.current === null) editBaseRef.current = fileRef.current;
    setHist((h) => ({ ...h, present: addNode(h.present, raw) }));
    setSelected(new Set([raw.id]));
    setEditingId(raw.id);
  };

  /** The ids plus the nodes inside any group among them: a group carries its members, as in Obsidian. */
  const withMembers = useCallback((selection: ReadonlySet<string>): Set<string> => {
    const ids = new Set(selection);
    const text = JSON.stringify(fileRef.current);
    for (const node of fileRef.current.nodes) {
      if (selection.has(node.id) && node.type === "group") {
        for (const member of readyCore().canvasGroupMembers(text, node.id)) ids.add(member);
      }
    }
    return ids;
  }, []);

  // Keys (see canvasKeyAction): delete, undo, redo, and arrows that nudge the selection. Never while typing.
  // Taken ahead of the ink page's own keys, and only for the cards: a selection to delete or nudge, or a card
  // step that is the newest to undo or redo. Everything else is left to the ink page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = canvasKeyAction(
        { screenActive, focusWithin, editing: editingId !== null, textEntry: isTextEntry(event.target) },
        { key: event.key, ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey },
      );
      if (!action) return;
      if (action.kind === "undo" || action.kind === "redo") {
        if (!cardsTake(action.kind)) return;
        event.preventDefault();
        event.stopPropagation();
        setHist((h) => (action.kind === "undo" ? undo(h) : redo(h)));
        return;
      }
      if (live.size === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (action.kind === "delete") {
        const ids = live;
        setHist((h) => record(h, removeItems(h.present, ids)));
        setSelected(new Set());
      } else {
        const ids = withMembers(live);
        setHist((h) => record(h, moveItems(h.present, ids, action.dx, action.dy)));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [screenActive, focusWithin, editingId, cardsTake, live, withMembers]);

  // Old canvases kept their strokes in the file as `wfInk`: move them into the board's folder once, before it mounts.
  useEffect(() => {
    if (broken || migrationStartedRef.current) return;
    migrationStartedRef.current = true;
    migrateCanvasInk(inkDeps.chunks, path, fileRef.current).then(
      (next) => {
        if (next) preview(() => next);
        setInkReady(true);
      },
      (err) => {
        setSaveError(`Could not move this canvas's old ink: ${formatError(err)}`);
        setInkReady(true);
      },
    );
  }, [broken, inkDeps, path, preview]);

  /** The canvas point under a client point. */
  const pointAt = (client: Point): Point => {
    const rect = wrapperRef.current?.querySelector("[data-ink-board]")?.getBoundingClientRect();
    return rect ? canvasPointAt(client, rect, scaleRef.current) : { x: 0, y: 0 };
  };
  /** The canvas point at the middle of the visible page. */
  const centre = (): Point => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    return pointAt({ x: (rect?.left ?? 0) + (rect?.width ?? 0) / 2, y: (rect?.top ?? 0) + (rect?.height ?? 0) / 2 });
  };

  /** Stores pictures and places each as a file node, one after another from `at`. */
  const addPictures = async (pictures: File[], at: Point) => {
    let spot = at;
    for (const picture of pictures) {
      try {
        const path = await images.store(picture);
        const size = pictureSize(await loadNaturalSize(picture));
        const raw = makeNode("file", spot, size, { file: `${prefix}${path}` });
        edit((f) => addNode(f, raw));
        setSelected(new Set([raw.id]));
        spot = { x: spot.x + 24, y: spot.y + 24 };
      } catch (err) {
        setPictureError(formatError(err));
      }
    }
  };

  // Pictures dropped or pasted onto the page become cards; the ink page never sees them.
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (isTextEntry(event.target)) return;
    const pictures = Array.from(event.dataTransfer.files).filter(isImage);
    if (pictures.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void addPictures(pictures, pointAt({ x: event.clientX, y: event.clientY }));
  };
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (isTextEntry(event.target)) return;
    const pictures = Array.from(event.clipboardData.files).filter(isImage);
    if (pictures.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void addPictures(pictures, centre());
  };

  const addGroup = () => {
    const picked = fileRef.current.nodes.filter((n) => live.has(n.id));
    let x: number;
    let y: number;
    let width: number;
    let height: number;
    if (picked.length > 0) {
      const minX = Math.min(...picked.map((n) => n.x));
      const minY = Math.min(...picked.map((n) => n.y));
      const maxX = Math.max(...picked.map((n) => n.x + n.width));
      const maxY = Math.max(...picked.map((n) => n.y + n.height));
      x = Math.round(minX - 24);
      y = Math.round(minY - 36);
      width = Math.max(GROUP_SIZE.width, Math.round(maxX - minX + 48));
      height = Math.max(GROUP_SIZE.height, Math.round(maxY - minY + 60));
    } else {
      const at = centre();
      x = at.x - 160;
      y = at.y - 100;
      width = GROUP_SIZE.width;
      height = GROUP_SIZE.height;
    }
    const raw = makeNode("group", { x, y }, { width, height });
    // Put groups behind cards so cards inside remain directly clickable and draggable.
    edit((f) => ({ ...f, nodes: [raw, ...f.nodes] }));
    setSelected(new Set([raw.id]));
  };

  const filteredFilePaths = useMemo(() => {
    const q = filePath.trim().toLowerCase();
    if (!q) return filePaths;
    return filePaths.filter((p) => p.toLowerCase().includes(q));
  }, [filePaths, filePath]);

  const commitFilePath = (rawPath: string) => {
    const next = rawPath.trim();
    if (!next) return;
    const at = centre();
    edit((f) => addNode(f, makeNode("file", { x: at.x - 160, y: at.y - 60 }, CARD_SIZE, { file: next })));
    setFilePath("");
    setFileCursor(-1);
    setAdding(null);
  };

  const addFile = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const picked = fileCursor >= 0 && fileCursor < filteredFilePaths.length ? filteredFilePaths[fileCursor]! : filePath;
    commitFilePath(picked);
  };
  const addLink = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = url.trim();
    if (!address) return;
    const at = centre();
    edit((f) => addNode(f, makeNode("link", { x: at.x - 160, y: at.y - 60 }, CARD_SIZE, { url: address })));
    setUrl("");
    setAdding(null);
  };

  if (broken) {
    return (
      <div className="canvas-editor canvas-editor--broken" role="alert">
        <p>This canvas cannot be shown, so it is left as it is.</p>
        <p className="muted">{loadError}</p>
      </div>
    );
  }

  const noteTransfer = (warnings: string[]) =>
    setTransferNote(warnings.length === 0 ? null : `${warnings.length} ${warnings.length === 1 ? "detail" : "details"} could not carry over: ${warnings.join("; ")}`);

  /** Adds an Excalidraw drawing to the page as one undoable step; its strokes join the board. */
  const importDrawingFile = async (drawing: File) => {
    try {
      const result = await importDrawing(fileRef.current, await drawing.text(), images.store);
      // The board saves its page as it unmounts: the drawing's strokes join only once that save has landed.
      setInkReady(false);
      await afterCommit();
      await inkDeps.chunks.settled();
      const next = (await migrateCanvasInk(inkDeps.chunks, path, result.file)) ?? result.file;
      edit(() => next);
      noteTransfer(result.warnings);
    } catch (err) {
      setTransferNote(`Could not import ${drawing.name}: ${formatError(err)}`);
    } finally {
      setInkReady(true);
    }
  };

  const exportDrawingFile = async () => {
    try {
      const result = await exportDrawing(fileRef.current, images.fetch);
      downloadBlob(new Blob([result.json], { type: "application/json" }), "page.excalidraw");
      noteTransfer(result.warnings);
    } catch (err) {
      setTransferNote(`Could not export the page: ${formatError(err)}`);
    }
  };

  const problem = loadError ?? saveError ?? pictureError ?? transferNote;

  const boardActions: CanvasBoardActions = {
    press: () => {
      if (focusesOnPress({ screenActive, textEntry: false })) wrapperRef.current?.focus({ preventScroll: true });
      if (editingId !== null) endEdit();
    },
    select: setSelected,
    withMembers,
    fileNow: () => fileRef.current,
    preview,
    commit,
    beginEdit,
    endEdit,
    createText,
  };

  return (
    <div
      className="canvas-editor"
      ref={wrapperRef}
      // Focusable (by Tab too) so the delete, undo and arrow keys, which need focus inside the canvas, reach it.
      tabIndex={0}
      aria-label="Freeform page"
      onFocus={() => setFocusWithin(true)}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        // A focused button that turns disabled drops focus to nowhere: keep it here so the keys still work.
        const from: EventTarget = event.target;
        if (event.relatedTarget === null && from instanceof HTMLButtonElement && from.disabled) {
          wrapperRef.current?.focus({ preventScroll: true });
          return;
        }
        setFocusWithin(false);
        endEdit();
      }}
      onPointerDown={(event) => {
        if (isTextEntry(event.target)) return;
        if (focusesOnPress({ screenActive, textEntry: false })) wrapperRef.current?.focus({ preventScroll: true });
        if (editingId !== null) endEdit();
      }}
      onPasteCapture={onPaste}
      onDragOverCapture={onDragOver}
      onDropCapture={onDrop}
    >
      {/* With the page, not the bar: the bar shows only while this tab has focus. */}
      {problem ? (
        <span className="canvas-editor__status" role="alert">
          {problem}
        </span>
      ) : issues.length > 0 ? (
        <span className="canvas-editor__status muted" title={issues.map((issue: { message: string }) => issue.message).join("\n")}>
          {issues.length} {issues.length === 1 ? "issue" : "issues"} in this canvas
        </span>
      ) : null}
      {inkReady ? (
        <InkHost
          noteId={path}
          body=""
          deps={inkDeps}
          board={{
            size: BOARD_SIZE,
            layer: (view) => {
              scaleRef.current = view.scale;
              return (
                <CanvasBoardLayer
                  view={view}
                  file={file}
                  prefix={prefix}
                  selected={live}
                  editingId={editingId}
                  pictureUrls={pictureUrls}
                  paste={images.paste}
                  openFile={onOpenFile}
                  actions={boardActions}
                />
              );
            },
            insertItems: [
              {
                label: "Note or file…",
                title: "Add a workspace note, paper, or file card",
                icon: <CanvasFileGlyph />,
                onSelect: () => setAdding("file"),
              },
              {
                label: "Link…",
                title: "Add a web link card",
                icon: <CanvasLinkGlyph />,
                onSelect: () => setAdding("link"),
              },
              {
                label: "Group",
                title: "Wrap selected cards (or add an empty labeled frame to move cards together)",
                icon: <CanvasGroupGlyph />,
                onSelect: addGroup,
              },
            ],
            moreSections: canvasMoreSections({
              onAddText: () => createText(placeText(centre())),
              onAddGroup: addGroup,
              onAddFile: () => setAdding("file"),
              onAddLink: () => setAdding("link"),
              onImport: () => drawingInputRef.current?.click(),
              onExport: () => void exportDrawingFile(),
            }),
            history: {
              canUndo: canUndo(hist),
              canRedo: canRedo(hist),
              inkSteps,
              undo: () => {
                if (!cardsTake("undo")) return false;
                setHist(undo);
                return true;
              },
              redo: () => {
                if (!cardsTake("redo")) return false;
                setHist(redo);
                return true;
              },
            },
            barEnd: (
              <input
                ref={drawingInputRef}
                type="file"
                accept=".excalidraw,.md,.json,application/json"
                hidden
                aria-label="Excalidraw drawing"
                onChange={(event) => {
                  const drawing = event.target.files?.[0];
                  event.target.value = "";
                  if (drawing) void importDrawingFile(drawing);
                }}
              />
            ),
          }}
        />
      ) : null}
      {adding === "file" ? (
        <Modal
          title="Add note or file"
          onClose={() => {
            setFilePath("");
            setFileCursor(-1);
            setAdding(null);
          }}
        >
          <form onSubmit={addFile} className="canvas-add-modal">
            <label className="canvas-add-modal__field">
              <span>Note or file</span>
              <input
                aria-label="Note or file path"
                placeholder="Filter workspace files or type a path…"
                autoFocus
                value={filePath}
                onChange={(event) => {
                  setFilePath(event.target.value);
                  setFileCursor(-1);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" && filteredFilePaths.length > 0) {
                    event.preventDefault();
                    setFileCursor((i) => Math.min(filteredFilePaths.length - 1, i + 1));
                  } else if (event.key === "ArrowUp" && filteredFilePaths.length > 0) {
                    event.preventDefault();
                    setFileCursor((i) => Math.max(-1, i - 1));
                  }
                }}
              />
            </label>
            {filePaths.length > 0 ? (
              <div className="canvas-file-picker-list" role="listbox" aria-label="Workspace files">
                {filteredFilePaths.length > 0 ? (
                  filteredFilePaths.map((p, index) => (
                    <OptionButton
                      key={p}
                      selected={index === fileCursor || p === filePath.trim()}
                      onClick={() => commitFilePath(p)}
                    >
                      {p}
                    </OptionButton>
                  ))
                ) : (
                  <p className="muted canvas-file-picker-empty">No matching files — press Enter to link this path.</p>
                )}
              </div>
            ) : null}
            <ModalActions>
              <Button
                variant="cancel"
                onClick={() => {
                  setFilePath("");
                  setFileCursor(-1);
                  setAdding(null);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Add file
              </Button>
            </ModalActions>
          </form>
        </Modal>
      ) : null}
      {adding === "link" ? (
        <Modal
          title="Add web link"
          onClose={() => {
            setUrl("");
            setAdding(null);
          }}
        >
          <form onSubmit={addLink} className="canvas-add-modal">
            <label className="canvas-add-modal__field">
              <span>Web address</span>
              <input
                aria-label="Web address"
                placeholder="https://…"
                type="url"
                autoFocus
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <ModalActions>
              <Button
                variant="cancel"
                onClick={() => {
                  setUrl("");
                  setAdding(null);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Add link
              </Button>
            </ModalActions>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

function CanvasFileGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  );
}

function CanvasLinkGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

function CanvasGroupGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="15" rx="2" strokeDasharray="3 2" />
      <path d="M6 2h6" />
    </svg>
  );
}
