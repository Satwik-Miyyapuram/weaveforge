/**
 * Pure helpers for `scripts/check-wasm-budget.mjs`: the gzipped size the browser
 * downloads, measured against a budget. No I/O, so the tests can pin them.
 */
import { gzipSync } from "node:zlib";

/**
 * Repo-relative paths the browser downloads: the module and the wasm-bindgen
 * JS glue, which grows with every export. The budget is their summed gzip size.
 */
export const WASM_BUDGET_FILES = ["packages/wf-wasm/pkg/wf_wasm_bg.wasm", "packages/wf-wasm/pkg/wf_wasm.js"];

// Lower it when the size drops; raising it needs a note here saying which
// crate or feature made it grow.
// - Bulk: wf-core modules ported from TS (search, papers, sync, workspace, paste,
//   ink, reader, citations, repositories, ...), mostly serde for record shapes and
//   wasm-bindgen glue. regex-lite, not regex (Unicode tables cost ~270 KB); no url
//   crate (idna tables cost 88 KB; the browser has URL). The .wasm loads lazily.
// - OneNote import: onenote_parser crate + wf-core onenote module, ~155 KB.
// - Pure-Rust BM25+ index replacing JS minisearch: ~2,662.5 KB gzipped, Windows build.
export const WASM_GZIP_BUDGET = 2672 * 1024;

/**
 * Gzipped byte length of a module, with zlib's default options.
 * @param {Uint8Array} bytes the raw module
 * @returns {number} compressed length in bytes
 */
export function gzipSize(bytes) {
  return gzipSync(bytes).length;
}

/**
 * Compare a gzipped size with the budget and describe the result.
 * @param {number} gzipBytes measured gzipped size
 * @param {number} budget the budget in bytes
 * @returns {{ ok: boolean, message: string }}
 */
export function checkWasmBudget(gzipBytes, budget) {
  if (gzipBytes <= budget) {
    return { ok: true, message: `WASM budget OK: ${kb(gzipBytes)} gzipped (budget ${kb(budget)})` };
  }
  return {
    ok: false,
    message:
      `WASM budget FAIL: ${kb(gzipBytes)} gzipped is over the ${kb(budget)} budget. ` +
      "Shrink it, or raise WASM_GZIP_BUDGET in scripts/lib/wasm-budget.mjs with a note saying what grew.",
  };
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
