/**
 * Last settled node positions per project, kept in memory.
 *
 * Opening the Graph tab used to lay every node out from scratch, with 80 ticks
 * of the force simulation run synchronously before the first paint. Remembering
 * where the nodes settled lets the next mount draw at those positions straight
 * away. Only nodes with no remembered position are placed, and the simulation
 * settles from there.
 */

import { registerSessionReset } from "@/lib/cache/parts";

export interface Point {
  x: number;
  y: number;
}

/** The little a node needs to carry a position; the canvas's own node type satisfies it. */
export interface PositionedNode {
  id: string;
  x?: number | null;
  y?: number | null;
}

/** Projects whose positions are kept; the least recently laid out one is dropped first. */
export const MAX_REMEMBERED_PROJECTS = 4;
const MAX_NODES_PER_PROJECT = 5_000;

const settledByProject = new Map<string, Map<string, Point>>();
let settledResetRegistered = false;

function isPlaced(node: PositionedNode): boolean {
  return Number.isFinite(node.x) && Number.isFinite(node.y);
}

/**
 * Record where each placed node is now. Merges into what is already remembered,
 * so nodes a filter hid this time keep their old position for when they return.
 */
export function rememberPositions(projectId: string, nodes: readonly PositionedNode[]): void {
  if (!settledResetRegistered) {
    settledResetRegistered = true;
    registerSessionReset(() => settledByProject.clear());
  }
  // Re-inserting moves the project to the end, so Map order is recency order.
  const store = settledByProject.get(projectId) ?? new Map<string, Point>();
  settledByProject.delete(projectId);
  settledByProject.set(projectId, store);
  while (settledByProject.size > MAX_REMEMBERED_PROJECTS) {
    settledByProject.delete(settledByProject.keys().next().value as string);
  }
  for (const node of nodes) {
    if (isPlaced(node)) {
      if (store.has(node.id)) store.delete(node.id);
      store.set(node.id, { x: node.x as number, y: node.y as number });
      if (store.size > MAX_NODES_PER_PROJECT) {
        store.delete(store.keys().next().value as string);
      }
    }
  }
}

export function cachedPosition(projectId: string, nodeId: string): Point | undefined {
  return settledByProject.get(projectId)?.get(nodeId);
}

/** Radius of the ring unplaced nodes are spread on. Grows with the graph so new nodes do not start stacked. */
export function ringRadius(count: number): number {
  return Math.max(40, Math.sqrt(count) * 18);
}

/**
 * Give every node without a position one, in place. A remembered position wins;
 * the rest are spread evenly on a ring around the origin.
 *
 * Returns true when every node already had a position (from memory or from an
 * earlier layout), so the caller can let the simulation settle quickly.
 */
export function seedNodePositions<T extends PositionedNode>(projectId: string, nodes: T[]): boolean {
  const unplaced: T[] = [];
  for (const node of nodes) {
    if (isPlaced(node)) continue;
    const remembered = cachedPosition(projectId, node.id);
    if (remembered) {
      node.x = remembered.x;
      node.y = remembered.y;
    } else {
      unplaced.push(node);
    }
  }
  const radius = ringRadius(nodes.length);
  unplaced.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / unplaced.length;
    node.x = Math.cos(angle) * radius;
    node.y = Math.sin(angle) * radius;
  });
  return nodes.length > 0 && unplaced.length === 0;
}
