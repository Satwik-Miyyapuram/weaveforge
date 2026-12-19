#!/usr/bin/env node
/** Copy the PDFium WASM into public/ so lib/pdfium.ts can fetch "/pdfium.wasm" same-origin. */
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFingerprint, isBuildCurrent, writeBuildStamp } from "../../../scripts/lib/build-stamp.mjs";

const require = createRequire(import.meta.url);
const self = fileURLToPath(import.meta.url);
const repoRoot = join(dirname(self), "..", "..", "..");
const publicDir = join(dirname(self), "..", "public");
const pdfiumWasm = require.resolve("@embedpdf/pdfium/pdfium.wasm");
const dest = join(publicDir, "pdfium.wasm");

const stampFile = join(publicDir, ".pdfium.stamp.json");
const fingerprint = buildFingerprint({
  root: repoRoot,
  inputs: [pdfiumWasm, self, join(repoRoot, "scripts/lib/build-stamp.mjs")],
});
if (isBuildCurrent({ stampFile, fingerprint, outputs: [dest] })) {
  console.log("copy-pdfium: up to date (stamp hit)");
  process.exit(0);
}

mkdirSync(publicDir, { recursive: true });
copyFileSync(pdfiumWasm, dest);
console.log(`Copied PDFium WASM → ${dest}`);
writeBuildStamp({ stampFile, fingerprint });
