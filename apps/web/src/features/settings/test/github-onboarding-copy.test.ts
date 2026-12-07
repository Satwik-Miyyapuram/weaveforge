import assert from "node:assert/strict";
import { test } from "node:test";

import { SKIP_COPY } from "../application/github-onboarding-copy";

test("the skip copy says the files stay here and GitHub is optional", () => {
  assert.match(SKIP_COPY, /Your files stay on this computer/);
  assert.match(SKIP_COPY, /GitHub is optional/);
  assert.match(SKIP_COPY, /Settings, Workspace folder/);
});

