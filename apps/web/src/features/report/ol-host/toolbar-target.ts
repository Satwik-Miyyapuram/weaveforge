// Where the IDE's top bar goes. Each mounted IDE has its own target, so two
// open editors never put their bars into one toolbar row. The host gives it a
// place in its toolbar row while that editor is the focused one; with none,
// the bar is hidden.
import { createContext, useContext, useSyncExternalStore } from 'react'

export type ToolbarTarget = {
  get(): HTMLElement | null
  set(el: HTMLElement | null): void
  subscribe(listener: () => void): () => void
}

export function createToolbarTarget(): ToolbarTarget {
  let target: HTMLElement | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => target,
    set(el) {
      if (el === target) return
      target = el
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const ToolbarTargetContext = createContext<ToolbarTarget | null>(null)

const none = createToolbarTarget()

export function useToolbarTarget(): HTMLElement | null {
  const store = useContext(ToolbarTargetContext) ?? none
  return useSyncExternalStore(store.subscribe, store.get, () => null)
}
