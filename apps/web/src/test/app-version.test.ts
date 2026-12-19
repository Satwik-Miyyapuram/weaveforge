/**
 * Mods check `minAppVersion` against NEXT_PUBLIC_APP_VERSION
 * (`lib/mods/app-mods.ts`), so every build must set it, to the shell's version.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("every build sets NEXT_PUBLIC_APP_VERSION from the shell's version", () => {
  const config = readFileSync(path.join(webRoot, "next.config.mjs"), "utf8");
  assert.match(config, /"\.\.", "shell", "tauri\.conf\.json"/);
  assert.match(config, /env: \{ \.\.\.\(DESKTOP \? exportOnly : servedOnly\)\.env, NEXT_PUBLIC_APP_VERSION: APP_VERSION \}/);
});
