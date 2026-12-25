/**
 * A mod's main.js is imported from a blob: URL (`lib/mods/app-mods.ts`), so the
 * web CSP's script-src must allow blob:, as the desktop shell's does.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("the web CSP lets a mod load from a blob URL", () => {
  const config = readFileSync(path.join(webRoot, "next.config.mjs"), "utf8");
  const match = /(["`])script-src\s+([^";]+)\1/.exec(config);
  assert.ok(match, "expected a script-src directive in next.config.mjs");
  const sources = match[2]!.trim().split(/\s+/);
  assert.ok(sources.includes("'self'"), `script-src must include 'self' (got: ${match[2]})`);
  assert.ok(sources.includes("blob:"), `script-src must include blob: (got: ${match[2]})`);
});
