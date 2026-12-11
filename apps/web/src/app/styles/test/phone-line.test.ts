/**
 * The phone page layout starts where the phone chrome (bottom nav) does:
 * below DESKTOP_BREAKPOINT_PX. A 599px page rule left 600-899px wide windows
 * with the phone nav over a desktop page layout.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DESKTOP_BREAKPOINT_PX } from "../../../lib/parts";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("no page rule uses the old 599px phone line", () => {
  assert.equal(DESKTOP_BREAKPOINT_PX, 900);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".css"))) {
    assert.doesNotMatch(readFileSync(path.join(dir, f), "utf8"), /max-width: 599px/, f);
  }
});
