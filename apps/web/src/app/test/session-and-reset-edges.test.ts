// Source-match checks for session-expired dialog and password reset edge cases.
// Each test pins one fix: Escape closes the dialog, focus moves in on open,
// the expired-link branch has a way back, and submit is guarded against double runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const appShell = readFileSync(new URL("../app-shell.tsx", import.meta.url), "utf8");
const modal = readFileSync(new URL("../../components/modal.tsx", import.meta.url), "utf8");
const resetScreen = readFileSync(new URL("../../components/password-reset-screen.tsx", import.meta.url), "utf8");

test("session expired dialog wraps LoginScreen in Modal for Escape close and focus trapping", () => {
  assert.match(appShell, /<Modal title="Sign in again" onClose=\{\(\) => setOpen\(false\)\}[^>]*>\s*<LoginScreen offerNoAccount=\{false\} \/>\s*<\/Modal>/);
  assert.match(modal, /e\.key === "Escape"/);
  assert.match(modal, /focusFirstField\(node\)/);
  assert.match(modal, /e\.key !== "Tab"/);
});

test("expired reset link branch links back to sign in", () => {
  assert.match(resetScreen, /<Button variant="link" href="\/">Back to sign in<\/Button>/);
});

test("reset submit is guarded against double runs", () => {
  assert.match(resetScreen, /const busyRef = useRef\(false\)/);
  assert.match(resetScreen, /if \(busyRef\.current\) return;/);
  assert.match(resetScreen, /busyRef\.current = false;\n\s*setBusy\(false\);/);
});
