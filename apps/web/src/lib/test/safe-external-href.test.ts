import assert from "node:assert/strict";
import test from "node:test";

import { sanitizeExternalHref } from "@/lib/safe-external-href";

test("sanitizeExternalHref allows clean http and https URLs", () => {
  assert.equal(sanitizeExternalHref("http://example.com/paper"), "http://example.com/paper");
  assert.equal(
    sanitizeExternalHref("  https://arxiv.org/abs/2401.00001?foo=1#sec  "),
    "https://arxiv.org/abs/2401.00001?foo=1#sec",
  );
});

test("sanitizeExternalHref rejects unsafe schemes, credentials, and relative/reader paths", () => {
  assert.equal(sanitizeExternalHref("javascript:alert(1)"), null);
  assert.equal(sanitizeExternalHref("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeExternalHref("file:///etc/passwd"), null);
  assert.equal(sanitizeExternalHref("https://user:pass@example.com/paper"), null);
  assert.equal(sanitizeExternalHref("https://user@example.com/paper"), null);
  assert.equal(sanitizeExternalHref("http://:secret@example.com/paper"), null);
  assert.equal(sanitizeExternalHref("/reader"), null);
  assert.equal(sanitizeExternalHref("/reader?paper=p1"), null);
  assert.equal(sanitizeExternalHref("//evil.test/paper"), null);
  assert.equal(sanitizeExternalHref(""), null);
  assert.equal(sanitizeExternalHref("   "), null);
  assert.equal(sanitizeExternalHref(null), null);
  assert.equal(sanitizeExternalHref(undefined), null);
});
