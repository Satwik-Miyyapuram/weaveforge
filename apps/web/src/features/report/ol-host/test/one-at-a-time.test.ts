import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { oneAtATime } from "../one-at-a-time";

test("a second run starts only after the first has finished, so two mounts never interleave", async () => {
  const serial = oneAtATime();
  const log: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const first = serial(async () => {
    log.push("a:start");
    await gate;
    log.push("a:end");
    return "a";
  });
  const second = serial(async () => {
    log.push("b:start");
    return "b";
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(log, ["a:start"], "b waits while a is between awaits");
  release();
  assert.equal(await first, "a");
  assert.equal(await second, "b");
  assert.deepEqual(log, ["a:start", "a:end", "b:start"]);
});

test("a failed run does not block the next one", async () => {
  const serial = oneAtATime();
  await assert.rejects(serial(async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(await serial(async () => 1), 1);
});

test("mountOverleafIde runs one at a time and renders synchronously", () => {
  const source = readFileSync(new URL("../mount.tsx", import.meta.url), "utf8");
  assert.match(source, /oneAtATime\(\)/);
  assert.match(source, /flushSync\(/, "the IDE takes window.io and its project id while rendering, before the next mount changes them");
});
