#!/usr/bin/env node
/** Copy the PDFium WASM into public/ so lib/pdfium.ts can fetch "/pdfium.wasm" same-origin. */
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
mkdirSync(publicDir, { recursive: true });
const dest = join(publicDir, "pdfium.wasm");
copyFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm"), dest);
console.log(`Copied PDFium WASM → ${dest}`);
