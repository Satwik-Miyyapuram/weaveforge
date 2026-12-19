/**
 * Settings → Mods: one row per installed mod with its switch, version,
 * permissions and state; a failing mod shows its error instead of breaking.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ModRows } from "../features/settings/ui/mods-panel";
import type { ModStatus } from "../lib/mods/runtime";

const rows: ModStatus[] = [
  { id: "word-count", name: "Word count", version: "1.2.0", author: "Ana", permissions: ["files:read"], state: "running", errors: [] },
  { id: "broken", name: "Broken", version: "0.1.0", permissions: ["files:write", "network:api.example.org"], state: "error", errors: ["boom"] },
  { id: "quiet", name: "Quiet", permissions: [], state: "off", errors: [] },
];

function html(allowed: boolean, enabled: string[]) {
  return renderToStaticMarkup(<ModRows rows={rows} allowed={allowed} enabled={enabled} onToggle={() => {}} />);
}

test("each mod shows its name, version, permissions and a link to its page", () => {
  const out = html(true, ["word-count", "broken"]);
  assert.match(out, /Word count/);
  assert.match(out, /1\.2\.0/);
  assert.match(out, /files:read/);
  assert.match(out, /network:api\.example\.org/);
  assert.match(out, /href="\/mods\?id=word-count"/);
});

test("a failing mod shows its error; switches follow the enabled list", () => {
  const out = html(true, ["word-count", "broken"]);
  assert.match(out, /boom/);
  assert.match(out, /role="alert"/);
  const checked = [...out.matchAll(/<input[^>]*aria-label="([^"]+)"[^>]*>/g)].filter((m) => /checked/.test(m[0])).map((m) => m[1]);
  assert.deepEqual(checked, ["Word count", "Broken"]);
});

test("with community mods not allowed every switch is disabled", () => {
  const out = html(false, ["word-count"]);
  const inputs = [...out.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
  assert.equal(inputs.length, 3);
  assert.ok(inputs.every((i) => /disabled/.test(i)));
});

test("no mods installed says where to put them", () => {
  const out = renderToStaticMarkup(<ModRows rows={[]} allowed enabled={[]} onToggle={() => {}} />);
  assert.match(out, /\.weaveforge\/mods/);
});
