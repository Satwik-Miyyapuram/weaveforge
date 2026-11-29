/**
 * Loads the Rust core once per page and resolves to its generated functions.
 * The glue is imported lazily so it stays out of first-load JS on every route
 * that renders a caller. A failed load (offline, a missed fetch) is dropped so
 * the next caller tries again. `source` is for tests (the .wasm bytes); the app
 * passes nothing and the browser fetches the module next to the glue.
 * `readyCore()` returns it synchronously once loaded.
 */
import {
  setRustCore,
  type FigureGeometry,
  type InkPage,
  type InkStroke,
} from "@weaveforge/core";
import type { FigurePlacement } from "@weaveforge/wasm";

export type RustCore = typeof import("@weaveforge/wasm");

/** UI typing for the Rust workspace types (crates/wf-core/src/sync/text_diff.rs). */
export type HunkPick = "ours" | "theirs" | "both";
export interface DiffLine {
  op: "same" | "ours" | "theirs";
  text: string;
}
/** Conflict marker lines, as the Rust core writes them. */
export const MARKER_OURS = "<<<<<<< this app";
export const MARKER_THEIRS = ">>>>>>> the folder";

let loaded: Promise<RustCore> | null = null;
let ready: RustCore | null = null;

/**
 * The .wasm bytes, fetched whole. Not `instantiateStreaming`: it finishes on the
 * main thread (v8.wasm.compileConsumeDone) and froze about one cold load in
 * eight for 2-5 s (0.9.8); `instantiate` on the bytes compiles lazily instead.
 */
export async function fetchWasm(url: Pick<URL, "href">): Promise<ArrayBuffer> {
  // Under webpack the url is its RelativeURL, whose href is the bare path; cache keys are absolute.
  const href = new URL(url.href, globalThis.location?.href).href;
  const cache = await openWasmCache();
  const hit = await cache?.match(href).catch(() => undefined);
  if (cache) void dropOthers(cache, href);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(href);
  if (!res.ok) throw new Error(`failed to fetch Wasm: ${res.status} ${res.statusText} fetching '${res.url || href}'`);
  if (cache) await cache.put(href, res.clone()).catch(() => undefined);
  return res.arrayBuffer();
}

/**
 * WebView2's HTTP cache skips the 9 MB .wasm, so each open fetched it again over
 * the custom protocol (~190 ms, 0.9.8). Cache Storage keeps it (~11 ms). The
 * file name carries the build hash, so every other entry is an older build.
 */
async function openWasmCache(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open("wf-core");
  } catch {
    return null;
  }
}

async function dropOthers(cache: Cache, href: string): Promise<void> {
  try {
    for (const req of await cache.keys()) if (req.url !== href) await cache.delete(req);
  } catch {
    // A blocked cache only keeps an old build around.
  }
}

export function loadCore(source?: BufferSource): Promise<RustCore> {
  loaded ??= import("@weaveforge/wasm")
    .then(async (core) => {
      await core.init({ module_or_path: source ?? (await fetchWasm(core.wasmUrl())) });
      ready = core;
      // Generated float fields read `number | null` (specta); the core contract keeps `number`.
      setRustCore(core as never);
      return core;
    })
    .catch((error: unknown) => {
      loaded = null;
      throw error;
    });
  return loaded;
}

/**
 * The loaded core, for synchronous callers such as React render. The app
 * shell awaits `loadCore()` before it renders anything that calls this, and
 * the web tests preload it, so a throw here means a caller ran too early.
 */
export function readyCore(): RustCore {
  if (!ready) throw new Error("Rust core not loaded yet: await loadCore() first");
  return ready;
}

/** The loaded core, or null before it loads. For screens that must render either way. */
export function coreIfReady(): RustCore | null {
  return ready;
}

/** The loaded core. Kept as an alias while callers move to `readyCore()`. */
export type TypedCore = RustCore;

export function typedCore(): TypedCore {
  return readyCore();
}

/** A stroke as the generated Rust bindings name it. */
export type WasmInkStroke = Parameters<RustCore["strokeClipText"]>[0][number];
/** A page as the generated SVG export names it. */
export type WasmInkSvgPage = Parameters<RustCore["inkPageSvg"]>[0];

// Bindings type f64 as number | null (NaN/Infinity serialise as null); core values are always finite.
export function toWasmInkStrokes(strokes: readonly InkStroke[]): WasmInkStroke[] {
  return strokes as unknown as WasmInkStroke[];
}

// Bindings type f64 as number | null (NaN/Infinity serialise as null); core values are always finite.
export function fromWasmInkStrokes(strokes: readonly WasmInkStroke[]): InkStroke[] {
  return strokes as unknown as InkStroke[];
}

// Bindings type f64 as number | null (NaN/Infinity serialise as null); core values are always finite.
export function toWasmInkPage(page: InkPage): WasmInkSvgPage {
  return page as unknown as WasmInkSvgPage;
}

/** A placed figure from the Rust core; an absent crop comes back as null, the model keeps it undefined. */
export function fromWasmFigure(figure: FigurePlacement): FigureGeometry {
  // Bindings type f64 as number | null (NaN/Infinity serialise as null); core values are always finite.
  const { crop, ...rest } = figure as unknown as Omit<FigureGeometry, "crop"> & { crop?: FigureGeometry["crop"] | null };
  return crop == null ? rest : { ...rest, crop };
}

export function fromWasmFigures(figures: readonly FigurePlacement[]): FigureGeometry[] {
  return figures.map(fromWasmFigure);
}
