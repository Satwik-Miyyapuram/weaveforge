import assert from "node:assert/strict";
import test from "node:test";
import { releaseNotesPreview } from "../application/release-notes-preview";

test("no notes, or only blank lines, means nothing to show (S15)", () => {
  assert.equal(releaseNotesPreview(null), null);
  assert.equal(releaseNotesPreview(""), null);
  assert.equal(releaseNotesPreview("  \n\r\n  "), null);
});

test("blank lines drop out and the rest are trimmed (S15)", () => {
  assert.deepEqual(releaseNotesPreview("## 0.9.6\r\n\n- Faster ink  \n- Fixes\n"), {
    lines: ["## 0.9.6", "- Faster ink", "- Fixes"],
    more: 0,
  });
});

test("long notes keep the first lines and count the rest (S15)", () => {
  const notes = Array.from({ length: 12 }, (_, i) => `- item ${i + 1}`).join("\n");
  const preview = releaseNotesPreview(notes, 8);
  assert.equal(preview?.lines.length, 8);
  assert.equal(preview?.lines[7], "- item 8");
  assert.equal(preview?.more, 4);
});
