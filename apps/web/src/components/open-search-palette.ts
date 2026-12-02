import type { PaletteMode } from "@weaveforge/wasm";

/**
 * Event the nav's search button fires.
 *
 * A DOM event rather than shared state or a context: the button lives in the
 * navigation and the palette lives in the shell's main region, two unrelated
 * trees, and threading a "please open" callback between them would put plumbing
 * in every component along the way for one interaction.
 *
 * Kept apart from `jump-to-palette.tsx` so the nav does not load the palette's code.
 */
export const OPEN_SEARCH_EVENT = "weaveforge:open-search";

/** A palette open asked for before the palette mounted; the palette takes it on mount. */
let pendingMode: PaletteMode | null = null;
let pendingAt = 0;

/**
 * How long an unanswered open stays pending. An early chord mounts the palette
 * at once; past this, no palette was there to take it (no project open), and
 * replaying it on a much later mount would open the palette unprompted.
 */
export const PENDING_OPEN_TTL_MS = 5_000;

/**
 * Ask the palette to open in `mode`, from anywhere. The palette is mounted after
 * idle, so an open asked for before that is kept and replayed when it mounts.
 */
export function openSearchPalette(mode: PaletteMode = "search"): void {
  pendingMode = mode;
  pendingAt = Date.now();
  window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT));
}

/** Read and clear the pending open. Non-null once per request, and only while fresh. */
export function takePendingOpen(now: number = Date.now()): PaletteMode | null {
  const was = pendingMode;
  pendingMode = null;
  return was !== null && now - pendingAt <= PENDING_OPEN_TTL_MS ? was : null;
}

/**
 * The palette's open chords, mirrored so the early trigger needs no palette code:
 * Ctrl/Cmd+K and Ctrl/Cmd+Shift+F search, Ctrl/Cmd+Shift+P lists commands. Must
 * agree with `paletteModeFor` in the core.
 *
 * Duplicated on purpose: this runs on the boot path, and calling the core needs
 * the wasm, which the boot must not load. The cross-check in
 * `open-search-palette.test.ts` keeps the two in step.
 */
export function paletteModeForChord(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
): PaletteMode | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (e.shiftKey) {
    if (key === "f") return "search";
    if (key === "p") return "commands";
    return null;
  }
  return key === "k" ? "search" : null;
}
