/**
 * Pure changes to a freeform page's file: move, patch, remove, add. Each returns
 * a new file and leaves the input alone, so the editor can keep a history of
 * whole-file snapshots (`canvas-history.ts`).
 */

import { newCanvasId, nodeBox, setInk, type CanvasFile, type RawCanvasNode } from "./canvas-doc";
import { decodeStroke, readInk, type InkStroke } from "./freeform-ink";

/** The ink strokes the file holds, malformed ones dropped. */
export function strokesOf(file: CanvasFile): InkStroke[] {
  return readInk(file.wfInk);
}

/** Moves the nodes and strokes in `ids` by a whole number of page pixels from their stored place. */
export function moveItems(file: CanvasFile, ids: ReadonlySet<string>, dx: number, dy: number): CanvasFile {
  const nodes = file.nodes.map((node) =>
    ids.has(node.id) ? { ...node, x: Math.round(node.x + dx), y: Math.round(node.y + dy) } : node,
  );
  const strokes = strokesOf(file).map((stroke) =>
    ids.has(stroke.id) ? { ...stroke, x: stroke.x + dx, y: stroke.y + dy } : stroke,
  );
  return setInk({ ...file, nodes }, strokes);
}

/** Sets fields on one node. */
export function patchNode(file: CanvasFile, id: string, patch: Partial<RawCanvasNode>): CanvasFile {
  return { ...file, nodes: file.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)) };
}

/** Removes the nodes and strokes in `ids`, and any edge that ends at a removed node. */
export function removeItems(file: CanvasFile, ids: ReadonlySet<string>): CanvasFile {
  const nodes = file.nodes.filter((node) => !ids.has(node.id));
  const gone = new Set(file.nodes.filter((node) => ids.has(node.id)).map((node) => node.id));
  const edges = file.edges.filter((edge) => !gone.has(edge.fromNode) && !gone.has(edge.toNode));
  const strokes = strokesOf(file).filter((stroke) => !ids.has(stroke.id));
  return setInk({ ...file, nodes, edges }, strokes);
}

export function addNode(file: CanvasFile, node: RawCanvasNode): CanvasFile {
  return { ...file, nodes: [...file.nodes, node] };
}

export function addStroke(file: CanvasFile, stroke: InkStroke): CanvasFile {
  return setInk(file, [...strokesOf(file), stroke]);
}

/** A page-pixel box. */
export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Every card and stroke as a page box, cards first; a stroke's box takes in its pen width. */
export function itemBoxes(file: CanvasFile): (PageBox & { id: string })[] {
  const boxes = file.nodes.map((node) => ({ id: node.id, ...nodeBox(node) }));
  for (const stroke of strokesOf(file)) {
    const points = decodeStroke(stroke);
    if (points.length === 0) continue;
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const half = stroke.w / 2;
    const x = Math.min(...xs) - half;
    const y = Math.min(...ys) - half;
    boxes.push({ id: stroke.id, x, y, width: Math.max(...xs) + half - x, height: Math.max(...ys) + half - y });
  }
  return boxes;
}

/**
 * The ids of the cards and strokes wholly inside `rect` (a marquee, I14). The
 * rect may have a negative width or height, as when dragged up or left.
 */
export function idsInRect(file: CanvasFile, rect: PageBox): string[] {
  const left = Math.min(rect.x, rect.x + rect.width);
  const right = Math.max(rect.x, rect.x + rect.width);
  const top = Math.min(rect.y, rect.y + rect.height);
  const bottom = Math.max(rect.y, rect.y + rect.height);
  return itemBoxes(file)
    .filter((b) => b.x >= left && b.y >= top && b.x + b.width <= right && b.y + b.height <= bottom)
    .map((b) => b.id);
}

/**
 * The cards and strokes in `ids` as a page of their own, for the clipboard
 * (I11). An edge comes along only when both its ends do.
 */
export function copyItems(file: CanvasFile, ids: ReadonlySet<string>): CanvasFile {
  const nodes = file.nodes.filter((node) => ids.has(node.id));
  const edges = file.edges.filter((edge) => ids.has(edge.fromNode) && ids.has(edge.toNode));
  const strokes = strokesOf(file).filter((stroke) => ids.has(stroke.id));
  return strokes.length > 0 ? { nodes, edges, wfInk: strokes } : { nodes, edges };
}

/**
 * Adds a copied page to `file`, moved by (dx, dy), every card, edge and
 * stroke under a fresh id. Returns the new file and the ids of the new cards
 * and strokes, to select them.
 */
export function pasteItems(
  file: CanvasFile,
  clip: CanvasFile,
  dx: number,
  dy: number,
  newId: () => string = newCanvasId,
): { file: CanvasFile; ids: string[] } {
  const strokes = strokesOf(clip);
  if (clip.nodes.length === 0 && strokes.length === 0) return { file, ids: [] };
  const renamed = new Map<string, string>();
  const nodes = clip.nodes.map((node) => {
    const id = newId();
    renamed.set(node.id, id);
    return { ...node, id, x: Math.round(node.x + dx), y: Math.round(node.y + dy) };
  });
  const edges = clip.edges.flatMap((edge) => {
    const fromNode = renamed.get(edge.fromNode);
    const toNode = renamed.get(edge.toNode);
    return fromNode && toNode ? [{ ...edge, id: newId(), fromNode, toNode }] : [];
  });
  const pasted = strokes.map((stroke) => ({ ...stroke, id: newId(), x: stroke.x + dx, y: stroke.y + dy }));
  const next = setInk({ ...file, nodes: [...file.nodes, ...nodes], edges: [...file.edges, ...edges] }, [
    ...strokesOf(file),
    ...pasted,
  ]);
  return { file: next, ids: [...nodes.map((node) => node.id), ...pasted.map((stroke) => stroke.id)] };
}
