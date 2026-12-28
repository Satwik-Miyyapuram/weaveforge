import { resolve } from "node:path";
import { loadEnvFile } from "../../scripts/lib/env-file.mjs";

/** Load gitignored local app/test-account env files into process.env (no overwrite). */
export function loadLocalDevEnv(repoRoot?: string) {
  const root = repoRoot ?? resolve(process.cwd(), "../..");
  const paths = [
    resolve(root, "apps/web/.env.local"),
    resolve(root, ".env.local"),
    resolve(root, "local-dev/test-accounts.env"),
  ];
  let loaded = false;

  for (const path of paths) {
    if (loadEnvFile(path, { skipEmpty: true })) loaded = true;
  }

  const pw = process.env.TEST_ACCOUNT_PASSWORD?.trim();
  if (pw) {
    if (!process.env.E2E_TEST_PASSWORD) process.env.E2E_TEST_PASSWORD = pw;
    if (!process.env.TT_A_PASSWORD) process.env.TT_A_PASSWORD = pw;
    if (!process.env.TT_B_PASSWORD) process.env.TT_B_PASSWORD = pw;
    if (!process.env.WEAVEFORGE_PASSWORD) process.env.WEAVEFORGE_PASSWORD = pw;
    if (!process.env.WEAVEFORGE_B_PASSWORD) process.env.WEAVEFORGE_B_PASSWORD = pw;
    if (!process.env.DEMO_CLIP_PASSWORD) process.env.DEMO_CLIP_PASSWORD = pw;
  }

  return loaded;
}
