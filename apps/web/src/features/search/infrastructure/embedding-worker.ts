/// <reference lib="webworker" />

/**
 * Sentence encoder, off the main thread: one forward pass is tens of ms of solid arithmetic, and a
 * corpus is thousands. The library is imported only here, so the runtime stays out of the main bundle.
 * Known failure point: onnxruntime-web resolving its WASM asset URLs inside a worker on `app://`.
 */

export interface EmbedWorkerRequest {
  id: number;
  type: "load" | "embed";
  model?: string;
  /** Where the weights come from; overridable for a mirror or a self-host. */
  host?: string;
  texts?: string[];
  /** Sentence encoders are trained with different prefixes for the two roles. */
  kind?: "passage" | "query";
  /** On `load`: how the model reads a sentence vector, and its role prefixes. */
  pooling?: "mean" | "cls";
  queryPrefix?: string;
  passagePrefix?: string;
}

export type EmbedWorkerResponse =
  | { id: number; type: "ready"; dimensions: number }
  | { id: number; type: "progress"; loaded: number; total: number }
  | { id: number; type: "vectors"; vectors: Float32Array[] }
  | { id: number; type: "error"; message: string };

type FeatureExtractor = (
  texts: string[],
  options: { pooling: "mean" | "cls"; normalize: boolean },
) => Promise<{ dims: number[]; data: Float32Array | number[] }>;

let extractor: FeatureExtractor | null = null;
/** Set on `load`; a CLS-pooled retriever read with mean pooling ranks badly. */
let pooling: "mean" | "cls" = "mean";
let queryPrefix = "";
let passagePrefix = "";
let dimensions = 0;

const post = (message: EmbedWorkerResponse) => (self as unknown as Worker).postMessage(message);

/**
 * Absolute base URL for the app's exported assets, derived from this worker's own script URL
 * (`/embedding-worker.js` at the app root): desktop serves from `app://weaveforge/`, web from a deployment root.
 */
function assetBase(): string {
  try {
    const url = (self as unknown as { location?: { href?: string } }).location?.href;
    if (typeof url === "string" && url.length > 0) {
      return new URL(".", url).href;
    }
  } catch {
    // Nothing usable; the root is the right guess for a served bundle.
  }
  return "/";
}

/** Worker threads for the ONNX runtime: several where shared memory exists, else one. */
function wasmThreads(): number {
  if (typeof SharedArrayBuffer === "undefined") return 1;
  const cores = (self as unknown as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency ?? 2;
  // Leave a core for the page; beyond four the returns are small and the memory is not.
  return Math.max(1, Math.min(4, cores - 1));
}

async function load(id: number, model: string, host?: string): Promise<void> {
  const base = assetBase();
  const runtime = globalThis as unknown as {
    __webpack_public_path__?: string;
    ort?: { env?: { wasm?: Record<string, unknown> } };
  };
  runtime.__webpack_public_path__ = base;

  const transformers = await import("@huggingface/transformers");
  const env = (transformers as unknown as Record<string, unknown>).env as Record<string, unknown> & {
    fetch?: typeof fetch;
    remoteHost?: string;
  };
  /*
   * `remoteHost` is deliberately not `host`: the library validates remote URLs as `http:`/`https:` only,
   * so an `app:` host empties the tokenizer's file list. `env.fetch` below routes the bytes to this app's cache.
   */
  env.allowLocalModels = false;

  // Where onnxruntime-web fetches its runtime, stated rather than inferred from the script URL. The assets
  // sit beside the worker (copied by `scripts/build-embedding-worker.mjs`). Threads need SharedArrayBuffer:
  // off on the web (no cross-origin isolation, init fails), on in the desktop shell.
  const backends = env.backends as { onnx?: { wasm?: Record<string, unknown> } } | undefined;
  const wasm = backends?.onnx?.wasm;
  if (wasm) {
    wasm.wasmPaths = base;
    wasm.numThreads = wasmThreads();
    wasm.proxy = false;
  }

  /*
   * Every library request is redirected to this app's cache by wrapping `env.fetch`: `remoteHost` stays
   * `https://huggingface.co` to satisfy the library's URL validators, and upstream is only the fallback.
   */
  const upstreamFetch = env.fetch as typeof fetch;
  /*
   * Where this app keeps the weights: `host` is the caller's cache (`app://weaveforge/models` on desktop),
   * same-origin because `app:` is not CORS-enabled. No host (a browser): weights come straight from upstream.
   */
  const cachePrefix = host ? `${host.replace(/\/+$/, "")}/` : null;
  const pinnedHost = (() => {
    try {
      return new URL(String(env.remoteHost)).host;
    } catch {
      return "huggingface.co";
    }
  })();
  env.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    try {
      const parsed = new URL(url);
      if (cachePrefix && parsed.host === pinnedHost) {
        // The library asked for `https://huggingface.co/<path>`; take the path and
        // ask this app's own model host for it instead.
        return upstreamFetch(`${cachePrefix}${parsed.pathname.replace(/^\/+/, "")}${parsed.search}`, init);
      }
    } catch {
      // Not a URL this recognises; let the library's own fetch have it.
    }
    return upstreamFetch(input as RequestInfo, init);
  }) as typeof fetch;

  const pipeline = (transformers as unknown as {
    pipeline: (task: string, model: string, options: Record<string, unknown>) => Promise<FeatureExtractor>;
  }).pipeline;

  try {
    extractor = await pipeline("feature-extraction", model, {
      // Quantized weights: a quarter of the download for a difference in ranking
      // that does not survive contact with a real corpus.
      dtype: "q8",
      progress_callback: (report: { status?: string; loaded?: number; total?: number }) => {
        if (report.status === "progress" && report.total) {
          post({ id, type: "progress", loaded: report.loaded ?? 0, total: report.total });
        }
      },
    });
  } catch (error) {
    // What the worker could see, for the case where the error names nothing.
    const selfUrl = (self as unknown as { location?: { href?: string } }).location?.href;
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n` +
        `[worker] self.location.href=${JSON.stringify(selfUrl)} assetBase=${JSON.stringify(base)} ` +
        `publicPath=${JSON.stringify(runtime.__webpack_public_path__)} ` +
        `wasmPaths=${JSON.stringify(wasm?.wasmPaths ?? null)}`,
    );
  }

  const probe = await extractor(["dimension probe"], { pooling, normalize: true });
  dimensions = probe.dims[probe.dims.length - 1] ?? 0;
  post({ id, type: "ready", dimensions });
}

async function embed(id: number, texts: string[], kind: "passage" | "query"): Promise<void> {
  if (!extractor) throw new Error("The encoder is not loaded.");

  // Asymmetric retrievers are trained with an instruction on the query side
  // (and some on the passage side); leaving it off costs real ranking quality.
  const prepared =
    kind === "query"
      ? texts.map((text) => queryPrefix + text.trim())
      : texts.map((text) => passagePrefix + text);
  const output = await extractor(prepared, { pooling, normalize: true });

  const flat = output.data instanceof Float32Array ? output.data : Float32Array.from(output.data);
  const width = output.dims[output.dims.length - 1] ?? dimensions;
  const vectors: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 1) {
    vectors.push(flat.slice(i * width, (i + 1) * width));
  }
  post({ id, type: "vectors", vectors });
}

self.addEventListener("message", (event: MessageEvent<EmbedWorkerRequest>) => {
  const request = event.data;
  void (async () => {
    try {
      if (request.type === "load") {
        pooling = request.pooling ?? "mean";
        queryPrefix = request.queryPrefix ?? "";
        passagePrefix = request.passagePrefix ?? "";
        await load(request.id, request.model ?? "Xenova/all-MiniLM-L6-v2", request.host);
      } else {
        await embed(request.id, request.texts ?? [], request.kind ?? "passage");
      }
    } catch (error) {
      post({
        id: request.id,
        type: "error",
        // The stack, not just the message: a library's one-line error names neither the file nor the value.
        message:
          error instanceof Error
            ? `${error.message}\n${(error.stack ?? "").split("\n").slice(0, 6).join("\n")}`
            : String(error),
      });
    }
  })();
});
