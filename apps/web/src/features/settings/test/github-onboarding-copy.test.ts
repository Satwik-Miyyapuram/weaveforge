import assert from "node:assert/strict";
import { test } from "node:test";

import { SKIP_COPY, WEB_SKIP_COPY } from "../application/github-onboarding-copy";

test("the skip copy says the files stay here and GitHub is optional", () => {
  assert.match(SKIP_COPY, /Your files stay on this computer/);
  assert.match(SKIP_COPY, /GitHub is optional/);
  assert.match(SKIP_COPY, /Settings, Workspace folder/);
});

test("the browser skip copy names no folder on this computer", () => {
  assert.match(WEB_SKIP_COPY, /GitHub is optional/);
  assert.doesNotMatch(WEB_SKIP_COPY, /this computer|Workspace folder/);
});
