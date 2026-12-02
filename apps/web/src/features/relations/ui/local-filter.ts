/**
 * Keeps the graph to the local neighbourhood. With no local set the wasm filter
 * only deep-copies every node and link (~30 ms on return to the graph), and both
 * callers read or copy the result again, so the inputs go back as they are.
 */
import { readyCore } from "@/lib/rust-core";

export function filterLocal<T extends { id: string }, L extends Record<"source" | "target", string | { id: string }>>(
  nodes: T[],
  links: L[],
  allowed: Set<string> | null,
): { nodes: T[]; links: L[] } {
  return allowed ? readyCore().filterGraphByNodes(nodes, links, allowed) : { nodes, links };
}
