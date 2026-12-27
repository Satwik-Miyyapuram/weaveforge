"use client";

/**
 * The canvas's cards and edges, drawn on the ink board's layer in canvas
 * pixels. The ink page owns the pen, eraser, lasso, pan and zoom; this layer
 * only takes the Text tool's drag (a new box) and, with the select tool, a
 * card's click (open it), drag (move it) and corner drag (resize it).
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { ImagePasteConfig } from "@/components/markdown/markdown-image-paste";
import type { InkBoardView } from "@/features/ink";

import { boardPageTransform, canvasPointAt, dragBox } from "../application/canvas-board";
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

type Gesture =
  | { kind: "box"; from: Point }
  | { kind: "move"; base: CanvasFile; ids: Set<string>; from: Point; id: string; moved: boolean }
  | { kind: "resize"; base: CanvasFile; id: string; from: Point; size: Size; picture: boolean };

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
      if (target?.closest?.("[data-resize]")) {
        const box = nodeBox(raw);
        g = { kind: "resize", base, id: raw.id, from: at, size: { width: box.width, height: box.height }, picture: isPicturePath(raw.file) };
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
    const size = g.picture
      ? resizeKeepAspect(g.size, dx)
      : { width: Math.max(MIN_SIZE, Math.round(g.size.width + dx)), height: Math.max(MIN_SIZE, Math.round(g.size.height + dy)) };
    actions.preview(() => patchNode(g.base, g.id, { width: size.width, height: size.height }));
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
      <div className="canvas-page" style={{ transform: boardPageTransform(view.scale) }}>
        <EdgeLayer nodes={file.nodes} edges={file.edges} />
        {[...file.nodes.filter((n) => n.type === "group"), ...file.nodes.filter((n) => n.type !== "group")].map((raw: RawCanvasNode) => {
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
              onChange={(patch) => actions.preview((f) => patchNode(f, raw.id, patch))}
              onEditStart={() => actions.beginEdit(raw.id)}
              onEditEnd={actions.endEdit}
              onSelect={() => actions.select(new Set([raw.id]))}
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
