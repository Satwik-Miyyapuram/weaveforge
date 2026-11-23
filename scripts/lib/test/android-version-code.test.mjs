import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** The Play Store refuses an upload whose versionCode is not above every earlier release's. */
const LAST_RELEASED = { versionName: "0.9.8", versionCode: 15 };

const gradle = readFileSync(new URL("../../../apps/android/app/build.gradle.kts", import.meta.url), "utf8");

test("the Android versionCode is above the last release's", () => {
  const code = Number(/^\s*versionCode\s*=\s*(\d+)\s*$/m.exec(gradle)?.[1]);
  const name = /^\s*versionName\s*=\s*"([^"]+)"\s*$/m.exec(gradle)?.[1];
  assert.ok(Number.isInteger(code), "versionCode is set in build.gradle.kts");
  assert.notEqual(name, LAST_RELEASED.versionName, "a new release has a new versionName");
  assert.ok(
    code > LAST_RELEASED.versionCode,
    `versionCode ${code} for ${name} must be above ${LAST_RELEASED.versionName}'s ${LAST_RELEASED.versionCode}`,
  );
});
