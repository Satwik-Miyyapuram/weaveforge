import type { Disposer, ModModalOptions } from "@weaveforge/mod-api";

export interface OpenModModal extends ModModalOptions {
  id: number;
}

let nextId = 1;
let current: OpenModModal | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

export function subscribeModModal(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getModModal(): OpenModModal | null {
  return current;
}

export function openModModal(options: ModModalOptions): Disposer {
  const id = nextId++;
  current = { id, ...options };
  notify();
  return () => {
    if (current?.id === id) {
      current = null;
      notify();
    }
  };
}

export function closeModModal(): void {
  if (!current) return;
  current = null;
  notify();
}
