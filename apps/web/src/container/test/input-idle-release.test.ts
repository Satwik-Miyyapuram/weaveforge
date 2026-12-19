/**
 * On desktop, going idle tells the shell (so WebView2 drops to its lower memory
 * level) and lets go of the folder-text cache, which refills on the next read.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { DesktopBridge } from "@/lib/desktop/desktop-bridge";
import { cachedText, resetVaultCacheForTests, watchVault } from "@/features/workspace/infrastructure/vault-read-cache";
import { onInputIdle } from "../input-idle-release";

afterEach(() => resetVaultCacheForTests());

function shellSpy() {
  const sent: boolean[] = [];
  return { sent, shell: { setInputIdle: (idle: boolean) => sent.push(idle) } as unknown as DesktopBridge };
}

async function loadsOf(path: string, reads: number, between: () => void = () => {}) {
  let loads = 0;
  const load = async () => {
    loads++;
    return "text";
  };
  for (let i = 0; i < reads; i++) {
    await cachedText(path, load);
    if (i === 0) between();
  }
  return loads;
}

test("going idle tells the shell and drops cached folder texts", async () => {
  watchVault({ onVaultChange: () => () => {} });
  const { sent, shell } = shellSpy();
  assert.equal(await loadsOf("a.md", 2, () => onInputIdle(shell, true)), 2, "read again after idle");
  assert.deepEqual(sent, [true]);
});

test("coming back from idle tells the shell and keeps the cache", async () => {
  watchVault({ onVaultChange: () => () => {} });
  const { sent, shell } = shellSpy();
  assert.equal(await loadsOf("b.md", 2, () => onInputIdle(shell, false)), 1, "second read is a hit");
  assert.deepEqual(sent, [false]);
});
