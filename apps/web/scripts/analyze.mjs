#!/usr/bin/env node
/** Run `npm run build` (prebuild + `next build --webpack`) with ANALYZE=true for @next/bundle-analyzer. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const result = spawnSync("npm", ["run", "build"], {
  cwd,
  stdio: "inherit",
  env: { ...process.env, ANALYZE: "true" },
  shell: true,
});
process.exit(result.status ?? 1);
