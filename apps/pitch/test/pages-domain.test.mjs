import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_PAGES_DOMAIN, resolvePagesDomain } from "../scripts/lib/pages-domain.mjs";

test("resolvePagesDomain defaults when unset or whitespace-only and trims valid hostnames", () => {
  assert.equal(resolvePagesDomain(undefined), DEFAULT_PAGES_DOMAIN);
  assert.equal(resolvePagesDomain(""), DEFAULT_PAGES_DOMAIN);
  assert.equal(resolvePagesDomain("   "), DEFAULT_PAGES_DOMAIN);
  assert.equal(resolvePagesDomain("  docs.weaveforge.org  "), "docs.weaveforge.org");
});

test("resolvePagesDomain rejects schemes, paths, ports, and whitespace", () => {
  for (const bad of [
    "https://www.weaveforge.org",
    "www.weaveforge.org/",
    "www.weaveforge.org:443",
    "www.weaveforge.org/path",
    "bad host.org",
    "-bad.weaveforge.org",
  ]) {
    assert.throws(() => resolvePagesDomain(bad), /Invalid PAGES_DOMAIN/);
  }
});
