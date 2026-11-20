import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { restoreNotice } from "../application/restore-notice";

test("no notice when the remembered folder reconnected or none was remembered", () => {
  assert.equal(restoreNotice(false), null);
});

test("a remembered folder that failed to reconnect says so, with a way to reconnect", () => {
  const notice = restoreNotice(true);
  assert.ok(notice);
  assert.equal(notice.title, "Workspace folder missing");
  assert.match(notice.body, /Reconnect/);
});

test("the restore component shows the notice with Reconnect and Dismiss buttons", () => {
  const source = readFileSync(new URL("../ui/workspace-folder-restore.tsx", import.meta.url), "utf8");
  assert.match(source, /release-notice-banner/);
  assert.match(source, />\s*Reconnect\s*</);
  assert.match(source, />\s*Dismiss\s*</);
});
