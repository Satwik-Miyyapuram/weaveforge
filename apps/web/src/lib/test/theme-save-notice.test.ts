/** S22: a failed theme save tells the user once, but not while the app is still starting. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appearanceSaveNotice } from "@/lib/theme/theme-persistence";

test("a real save failure gives a notice that the theme stays on this device", () => {
  assert.equal(
    appearanceSaveNotice(new Error("network down")),
    "Could not save the theme to your account; it stays on this device",
  );
});

test("a save before the container is ready gives no notice", () => {
  assert.equal(
    appearanceSaveNotice(new Error("App container not ready. Call ensureContainer() after disclaimer acceptance.")),
    null,
  );
});

test("a non-Error rejection still gives the notice", () => {
  assert.equal(typeof appearanceSaveNotice("boom"), "string");
});
