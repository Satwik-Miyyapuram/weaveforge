/**
 * The page-level design guards (design D20: G5 targets, G6 overflow).
 *
 * The self-test on planted pages, which needs no server and no account. The
 * real screens run in the Dev app (e2e-desktop/design-guards.spec.ts, part of
 * test:e2e:desktop): a browser keeps them behind the Connect GitHub gate.
 */
import { spawnSync } from "node:child_process";

function playwright(spec, env = {}) {
  const { status } = spawnSync("npm", ["run", "-s", "test:e2e", "--", spec], {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...env },
  });
  if (status !== 0) process.exit(status ?? 1);
}

playwright("e2e/design-guards-self.spec.ts", { PLAYWRIGHT_NO_SESSION: "1" });
