import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { parseWorkspaceMcpTools, readIndex, workspaceMcpTools } from "../repo-stats.mjs";

/**
 * Generated docs count lines in the files about to be committed, not in the
 * working copy. A file edited but not staged (Next.js rewrites
 * `apps/web/next-env.d.ts` on every dev run) used to skew the counts, so CI
 * disagreed with every local regeneration.
 */

// Git hooks export GIT_DIR (and in a linked worktree more), which would point
// every git call below at the real repository instead of the temp one.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}

const repo = mkdtempSync(path.join(tmpdir(), "repo-stats-"));
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

git("init", "-q");
git("config", "user.email", "test@example.com");
git("config", "user.name", "test");
git("config", "core.autocrlf", "false");
writeFileSync(path.join(repo, "a.ts"), "1\n2\n3\n");
writeFileSync(path.join(repo, "b é.ts"), "x\r\ny\r\n");
writeFileSync(path.join(repo, "empty.ts"), "");
git("add", ".");
git("commit", "-q", "-m", "init");

after(() => rmSync(repo, { recursive: true, force: true }));

describe("readIndex", () => {
  it("reads committed content, ignoring unstaged edits", () => {
    writeFileSync(path.join(repo, "a.ts"), "1\n2\n3\n4\n5\n");
    assert.equal(readIndex(repo, ["a.ts"]).get("a.ts"), "1\n2\n3\n");
  });

  it("reads staged content once a change is added", () => {
    git("add", "a.ts");
    assert.equal(readIndex(repo, ["a.ts"]).get("a.ts"), "1\n2\n3\n4\n5\n");
  });

  it("handles names with spaces and non-ASCII, CRLF content and empty files", () => {
    const files = readIndex(repo, ["b é.ts", "empty.ts"]);
    assert.equal(files.get("b é.ts"), "x\r\ny\r\n");
    assert.equal(files.get("empty.ts"), "");
  });

  it("leaves out paths that are not in the index", () => {
    writeFileSync(path.join(repo, "untracked.ts"), "u\n");
    assert.equal(readIndex(repo, ["untracked.ts", "a.ts"]).has("untracked.ts"), false);
  });

  it("returns an empty map for no paths", () => {
    assert.equal(readIndex(repo, []).size, 0);
  });
});

describe("workspaceMcpTools", () => {
  it("parses both plain strings and &format! descriptions", () => {
    const sample = `
const DRAFT_NOTE: &str = " Leaves a draft.";
pub const DEFAULT_PAGE_SPAN: u32 = 10;
fn tools() {
  tool("alpha", "Plain description.", json!({}), &[], false);
  tool("beta", &format!("Suggest thing.{DRAFT_NOTE}"), json!({}), &[], true);
  tool("gamma", &format!("Up to {DEFAULT_PAGE_SPAN} pages."), json!({}), &[], true);
  tool("delta", &format!("Kinds: {}.", kinds.join(", ")), json!({}), &[], true);
}
`;
    assert.deepEqual(parseWorkspaceMcpTools(sample, ["vault_page", "paper"]), [
      { name: "alpha", description: "Plain description." },
      { name: "beta", description: "Suggest thing. Leaves a draft." },
      { name: "gamma", description: "Up to 10 pages." },
      { name: "delta", description: "Kinds: vault_page, paper." },
    ]);
  });

  it("detects all 34 workspace MCP tools in apps/shell/src/local_http/mcp_tools.rs", () => {
    const tools = workspaceMcpTools();
    assert.equal(tools.length, 34);
    const search = tools.find((t) => t.name === "search_workspace");
    assert.ok(search);
    assert.doesNotMatch(search.description, /\{\}/);
    assert.match(search.description, /vault_page, paper, reading_list/);
    assert.ok(tools.some((t) => t.name === "suggest_note_create"));
    assert.ok(tools.some((t) => t.name === "get_ink_notes"));
    assert.ok(tools.some((t) => t.name === "export_bibtex"));
    assert.ok(tools.some((t) => t.name === "suggest_paper_add"));
    assert.ok(tools.some((t) => t.name === "experiment_tracking_setup"));
  });
});
