/**
 * One naming scheme for every conflict copy, as the Rust side's
 * `conflict_copy_path` (crates/wf-core/src/sync/folder_layout.rs) names it:
 * `<stem> (conflict YYYY-MM-DD)<ext>`, then ` (conflict YYYY-MM-DD 2)`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { conflictBasePath, conflictCopyPath, dayStamp } from "../conflict-path";

const DAY = "2026-12-02";

test("a copy is the stem, the day and the extension; later copies are numbered", () => {
  assert.equal(conflictCopyPath("p/notes/a.md", DAY, 1), "p/notes/a (conflict 2026-12-02).md");
  assert.equal(conflictCopyPath("p/notes/a.md", DAY, 3), "p/notes/a (conflict 2026-12-02 3).md");
});

test("kind extensions stay whole", () => {
  assert.equal(conflictCopyPath("p/papers/x.paper.md", DAY, 1), "p/papers/x (conflict 2026-12-02).paper.md");
  assert.equal(conflictCopyPath("n/foo.ink.md", DAY, 2), "n/foo (conflict 2026-12-02 2).ink.md");
  assert.equal(conflictCopyPath("n/x.annotations.json", DAY, 1), "n/x (conflict 2026-12-02).annotations.json");
  // A note's copy is a note of its own (as the notes repo makes it), so its ink pairs with it by name.
  assert.equal(conflictCopyPath("p/n.note.md", DAY, 1), "p/n (conflict 2026-12-02).note.md");
  // A name that is only the kind extension has no stem to keep it on.
  assert.equal(conflictCopyPath("p/.paper.md", DAY, 1), "p/.paper (conflict 2026-12-02).md");
});

test("a dot in a folder name or a leading dot is not an extension", () => {
  assert.equal(conflictCopyPath("my.notes/day one", DAY, 1), "my.notes/day one (conflict 2026-12-02)");
  assert.equal(conflictCopyPath("p/.gitignore", DAY, 1), "p/.gitignore (conflict 2026-12-02)");
});

test("the day is the UTC date", () => {
  assert.equal(dayStamp(Date.UTC(2026, 11, 2, 23, 59)), "2026-12-02");
});

test("every copy name maps back to its original", () => {
  for (const path of ["p/notes/a.md", "p/papers/x.paper.md", "n/foo.ink.md", "n/x.annotations.json", "my.notes/day one"]) {
    for (const n of [1, 2, 12]) assert.equal(conflictBasePath(conflictCopyPath(path, DAY, n)), path, `${path} #${n}`);
  }
});

test("older copy names are still recognised", () => {
  assert.equal(conflictBasePath("p/a (conflict).md"), "p/a.md");
  assert.equal(conflictBasePath("p/a (conflict 2).md"), "p/a.md");
  assert.equal(conflictBasePath("p/idea.note (conflict).md"), "p/idea.note.md");
  assert.equal(conflictBasePath("p/a.conflict-20261120T101200Z.md"), "p/a.md");
  assert.equal(conflictBasePath("n/foo.conflict-20261120T101200Z.ink.md"), "n/foo.ink.md");
  assert.equal(conflictBasePath("n/foo.conflict-20261120T101200Z-2.ink.md"), "n/foo.ink.md");
});

test("ordinary names are not copies", () => {
  for (const path of ["p/a.md", "p/conflict.md", "p/a (conflicted).md", "p/Tag (conflict 2026-12-02).note.md", "p/x.paper.md"]) {
    assert.equal(conflictBasePath(path), null, path);
  }
});
