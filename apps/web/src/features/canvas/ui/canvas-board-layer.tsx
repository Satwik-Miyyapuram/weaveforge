"use client";

/**
 * The canvas's cards and edges, drawn on the ink board's layer in canvas
 * pixels. The ink page owns the pen, eraser, lasso, pan and zoom; this layer
 * only takes the Text tool's drag (a new box) and, with the select tool, a
 * card's click (open it), drag (move it) and corner drag (resize it).
 */
import { useCallback, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { ImagePasteConfig } from "@/components/markdown/markdown-image-paste";
import type { InkBoardView } from "@/features/ink";

import { BOARD_UNITS_PER_PX, boardPageTransform, canvasPointAt, dragBox } from "../application/canvas-board";
import { isPicturePath, nodeBox, nodeKind, pictureOf, type CanvasFile, type RawCanvasNode } from "../application/canvas-doc";
import { moveItems, patchNode } from "../application/freeform-edit";
import { MIN_SIZE, placeText, resizeKeepAspect, type Size } from "../application/freeform-geometry";
import { EdgeLayer } from "./canvas-edges";
import { CanvasCard } from "./canvas-nodes";
import { isTextEntry } from "./use-space-held";

type Point = { x: number; y: number };
type Box = Point & Size;

/** What the layer asks of the editor, which owns the file, its history and the selection. */
export interface CanvasBoardActions {
  /** A press on a card or with the Text tool: focus the page and close any open card. */
  press(): void;
  select(ids: ReadonlySet<string>): void;
  /** The ids plus the members of any group among them. */
  withMembers(ids: ReadonlySet<string>): Set<string>;
  /** The file as it is now, to start a gesture from. */
  fileNow(): CanvasFile;
  /** Changes the page without a history step (during a gesture or typing). */
  preview(change: (file: CanvasFile) => CanvasFile): void;
  /** Closes a gesture as one history step from `base`. */
  commit(base: CanvasFile): void;
  beginEdit(id: string): void;
  endEdit(): void;
  /** Adds a text box at `box` and opens it for typing. */
  createText(box: Box): void;
}

export interface CanvasBoardLayerProps {
  view: InkBoardView;
  file: CanvasFile;
  /** The canvas's folder, to find its pictures. */
  prefix: string;
  selected: ReadonlySet<string>;
  editingId: string | null;
  pictureUrls: ReadonlyMap<string, string>;
  paste: ImagePasteConfig;
  openFile: (path: string) => boolean;
  actions: CanvasBoardActions;
}

type ResizeDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

type Gesture =
  | { kind: "box"; from: Point }
  | { kind: "move"; base: CanvasFile; ids: Set<string>; from: Point; id: string; moved: boolean }
  | { kind: "resize"; base: CanvasFile; id: string; from: Point; box: Box; dir: ResizeDir; picture: boolean };

/** Computes the resized box from a starting box and drag delta, keeping opposite edges anchored. */
function resizedBox(start: Box, dir: ResizeDir, dx: number, dy: number, picture: boolean): Box {
  if (picture) {
    const signX = dir.includes("w") ? -1 : dir.includes("e") ? 1 : 0;
    const delta = signX !== 0 ? dx * signX : dir.includes("n") ? -dy : dy;
    const size = resizeKeepAspect({ width: start.width, height: start.height }, delta);
    const x = dir.includes("w") ? Math.round(start.x + start.width - size.width) : start.x;
    const y = dir.includes("n") ? Math.round(start.y + start.height - size.height) : start.y;
    return { x, y, width: size.width, height: size.height };
  }
  let { x, y, width, height } = start;
  if (dir.includes("e")) width = Math.max(MIN_SIZE, Math.round(start.width + dx));
  if (dir.includes("s")) height = Math.max(MIN_SIZE, Math.round(start.height + dy));
  if (dir.includes("w")) {
    width = Math.max(MIN_SIZE, Math.round(start.width - dx));
    x = Math.round(start.x + start.width - width);
  }
  if (dir.includes("n")) {
    height = Math.max(MIN_SIZE, Math.round(start.height - dy));
    y = Math.round(start.y + start.height - height);
  }
  return { x, y, width, height };
}

/** Screen pixels a press may wander and still be a click. */
const CLICK_SLOP = 3;

export function CanvasBoardLayer(props: CanvasBoardLayerProps) {
  const { view, file, actions } = props;
  const gesture = useRef<{ g: Gesture; pointerId: number; rect: { left: number; top: number }; screen: Point } | null>(null);
  const [draft, setDraft] = useState<Box | null>(null);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (gesture.current !== null || event.button !== 0 || isTextEntry(event.target)) return;
    const target = event.target as Element | null;
    const card = target?.closest?.("[data-node-id]") as HTMLElement | null;
    const rect = event.currentTarget.getBoundingClientRect();
    const at = canvasPointAt({ x: event.clientX, y: event.clientY }, rect, view.scale);
    let g: Gesture;
    if (view.boxTool) {
      g = { kind: "box", from: at };
    } else if (view.pointer && card) {
      const base = actions.fileNow();
      const raw = base.nodes.find((node) => node.id === card.dataset.nodeId);
      if (!raw) return;
      const resizeHandle = target?.closest?.("[data-resize]") as HTMLElement | null;
      if (resizeHandle) {
        const box = nodeBox(raw);
        const dir = (resizeHandle.dataset?.resize || resizeHandle.getAttribute?.("data-resize") || "se") as ResizeDir;
        g = { kind: "resize", base, id: raw.id, from: at, box, dir, picture: isPicturePath(raw.file) };
      } else {
        const ids = event.shiftKey ? new Set([...props.selected, raw.id]) : props.selected.has(raw.id) ? new Set(props.selected) : new Set([raw.id]);
        actions.select(ids);
        g = { kind: "move", base, ids: actions.withMembers(ids), from: at, id: raw.id, moved: false };
      }
    } else {
      return;
    }
    // Prevent native text selection and HTML5 drag ghosts (which fire pointercancel and hijack card movement).
    event.preventDefault();
    event.stopPropagation();
    if (typeof window !== "undefined") window.getSelection?.()?.removeAllRanges?.();
    actions.press();
    setDragging(true);
    gesture.current = { g, pointerId: event.pointerId, rect, screen: { x: event.clientX, y: event.clientY } };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = gesture.current;
    if (!held || event.pointerId !== held.pointerId) return;
    const at = canvasPointAt({ x: event.clientX, y: event.clientY }, held.rect, view.scale);
    const { g } = held;
    if (g.kind === "box") {
      setDraft(dragBox(g.from, at));
      return;
    }
    const dx = at.x - g.from.x;
    const dy = at.y - g.from.y;
    if (g.kind === "move") {
      if (Math.abs(event.clientX - held.screen.x) + Math.abs(event.clientY - held.screen.y) > CLICK_SLOP) g.moved = true;
      if (g.moved) actions.preview(() => moveItems(g.base, g.ids, dx, dy));
      return;
    }
    const next = resizedBox(g.box, g.dir, dx, dy, g.picture);
    actions.preview(() => patchNode(g.base, g.id, { x: next.x, y: next.y, width: next.width, height: next.height }));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = gesture.current;
    if (!held || event.pointerId !== held.pointerId) return;
    gesture.current = null;
    setDragging(false);
    const { g } = held;
    if (g.kind === "box") {
      setDraft(null);
      const at = canvasPointAt({ x: event.clientX, y: event.clientY }, held.rect, view.scale);
      actions.createText(dragBox(g.from, at) ?? placeText(g.from));
      view.leaveBoxTool();
      return;
    }
    actions.commit(g.base);
    if (g.kind === "move" && !g.moved && event.type !== "pointercancel") {
      const raw = g.base.nodes.find((node) => node.id === g.id);
      if (raw && nodeKind(raw) === "text") actions.beginEdit(raw.id);
    }
  };

  const orderedNodes = useMemo(
    () => [...file.nodes.filter((n) => n.type === "group"), ...file.nodes.filter((n) => n.type !== "group")],
    [file.nodes],
  );
  const handleNodeChange = useCallback(
    (patch: Partial<RawCanvasNode>, id: string) => actions.preview((f) => patchNode(f, id, patch)),
    [actions],
  );
  const handleNodeEditStart = useCallback((id: string) => actions.beginEdit(id), [actions]);
  const handleNodeSelect = useCallback((id: string) => actions.select(new Set([id])), [actions]);

  return (
    <div
      className="canvas-board"
      data-dragging={dragging ? "true" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDragStart={(event) => {
        if (!isTextEntry(event.target)) event.preventDefault();
      }}
    >
      <div
        className="canvas-page"
        style={
          {
            transform: boardPageTransform(view.scale),
            "--canvas-scale": String(Math.max(0.1, BOARD_UNITS_PER_PX * view.scale)),
          } as CSSProperties
        }
      >
        <EdgeLayer nodes={file.nodes} edges={file.edges} />
        {orderedNodes.map((raw: RawCanvasNode) => {
          const picture = pictureOf(raw, props.prefix);
          return (
            <CanvasCard
              key={raw.id}
              raw={raw}
              selected={props.selected.has(raw.id)}
              editing={props.editingId === raw.id}
              pictureUrl={picture ? props.pictureUrls.get(picture) : undefined}
              paste={props.paste}
              openFile={props.openFile}
              onChange={handleNodeChange}
              onEditStart={handleNodeEditStart}
              onEditEnd={actions.endEdit}
              onSelect={handleNodeSelect}
            />
          );
        })}
        {draft ? (
          <div
            className="canvas-board__draft"
            style={{ left: draft.x, top: draft.y, width: draft.width, height: draft.height }}
          />
        ) : null}
      </div>
    </div>
  );
}
