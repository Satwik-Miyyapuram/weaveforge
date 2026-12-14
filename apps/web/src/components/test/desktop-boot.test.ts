/**
 * The desktop app marks `<html data-desktop>` before the first paint. A pen
 * laptop's WebView reports only a coarse pointer, and the touch floor (44px
 * buttons) is for phones and tablets, so the CSS skips it under this mark.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { DESKTOP_BOOT_SCRIPT } from "../desktop-title-bar-boot";

function run(platform: string | undefined): boolean {
  const attrs = new Set<string>();
  const window = platform ? { weaveforge: { platform } } : {};
  const document = { documentElement: { setAttribute: (name: string) => attrs.add(name) } };
  new Function("window", "document", DESKTOP_BOOT_SCRIPT)(window, document);
  return attrs.has("data-desktop");
}

test("Windows, Linux and macOS are the desktop; phones, tablets and the browser are not", () => {
  assert.deepEqual(
    ["win32", "linux", "darwin", "android", "ios", undefined].map(run),
    [true, true, true, false, false, false],
  );
});
