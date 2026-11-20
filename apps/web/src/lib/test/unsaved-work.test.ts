import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { registerUnsavedWork, settleUnsavedWork, unsavedUpdateText, unsavedWorkCount } from "../unsaved-work";

test("the count sums every registered source, and unregistering removes one", () => {
  assert.equal(unsavedWorkCount(), 0);
  const stopA = registerUnsavedWork(() => 2);
  const stopB = registerUnsavedWork(() => 1);
  assert.equal(unsavedWorkCount(), 3);
  stopA();
  assert.equal(unsavedWorkCount(), 1);
  stopB();
  assert.equal(unsavedWorkCount(), 0);
});

test("a source that throws counts as one unsaved change, not as none", () => {
  const stop = registerUnsavedWork(() => {
    throw new Error("gone");
  });
  assert.equal(unsavedWorkCount(), 1);
  stop();
});

test("settle returns at once when nothing is pending", async () => {
  let slept = 0;
  const left = await settleUnsavedWork({ timeoutMs: 1000, stepMs: 100, sleep: async () => void (slept += 1) });
  assert.equal(left, 0);
  assert.equal(slept, 0);
});

test("settle waits for saves in flight to finish", async () => {
  let pending = 2;
  const stop = registerUnsavedWork(() => pending);
  const left = await settleUnsavedWork({
    timeoutMs: 1000,
    stepMs: 100,
    sleep: async () => void (pending -= 1),
  });
  assert.equal(left, 0);
  stop();
});

test("settle gives up after the timeout and reports what is left", async () => {
  const stop = registerUnsavedWork(() => 1);
  let slept = 0;
  const left = await settleUnsavedWork({ timeoutMs: 300, stepMs: 100, sleep: async () => void (slept += 1) });
  assert.equal(left, 1);
  assert.equal(slept, 3);
  stop();
});

test("the confirm text names the count", () => {
  assert.match(unsavedUpdateText(1), /^1 change is not saved yet/);
  assert.match(unsavedUpdateText(3), /^3 changes are not saved yet/);
});

test("the workspace registers its saves and the update install waits on them", () => {
  const screen = readFileSync(
    new URL("../../features/editor-workspace/ui/workspace-screen.tsx", import.meta.url),
    "utf8",
  );
  assert.match(screen, /registerUnsavedWork\(/);
  const hook = readFileSync(new URL("../../features/app-update/ui/use-app-update.ts", import.meta.url), "utf8");
  assert.match(hook, /settleUnsavedWork\(/);
  for (const ui of ["app-update-notice.tsx", "app-update-settings.tsx"]) {
    const text = readFileSync(new URL(`../../features/app-update/ui/${ui}`, import.meta.url), "utf8");
    assert.match(text, /unsavedUpdateText\(/, ui);
  }
});
