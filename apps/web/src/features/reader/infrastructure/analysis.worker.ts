/// <reference lib="webworker" />

/**
 * The document analysis, built off the main thread.
 *
 * A long paper's text layer is a few hundred thousand characters and the
 * analysis walks it several times; on a tablet that is a visible stall if it
 * runs where the pages paint. The worker owns nothing: it takes the same
 * pages the in-thread path would and calls the same core `analyzePdfDocument`,
 * so the two can never disagree about what is on a page. It also builds the
 * outline and the overlay index (`analysis-job.ts`), so the text runs cross
 * into wasm here and not on the main thread.
 */

import { loadCore, readyCore } from "@/lib/rust-core";
import { runAnalysisJob, type AnalysisRequest, type AnalysisResponse } from "./analysis-job";

export type { AnalysisRequest, AnalysisResponse, AnalysisWorkerPage } from "./analysis-job";

const post = (message: AnalysisResponse) => (self as unknown as Worker).postMessage(message);

self.addEventListener("message", async (event: MessageEvent<AnalysisRequest>) => {
  const data = event.data;
  if (!data || typeof data.id !== "number" || !Array.isArray(data.pages)) return;
  if (data.kind === "analysis") post({ id: data.id, type: "progress", percent: 20 });
  try {
    await loadCore();
  } catch (err) {
    post({ id: data.id, type: "error", message: err instanceof Error ? err.message : String(err) });
    return;
  }
  post(runAnalysisJob(data, readyCore()));
});
