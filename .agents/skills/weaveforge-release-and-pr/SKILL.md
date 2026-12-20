---
name: weaveforge-release-and-pr
description: >-
  Checklist for committing task changes, updating user and generated docs,
  running preflight, passing DCO sign-off checks, and preparing branches or PRs
  in WeaveForge. Use when finishing a task, committing work, or pushing a PR.
---

# WeaveForge Commit, Docs & PR Workflow

## Steps

1. **User-visible changes → update user docs:** edit the covering `docs/using/` page (each page's `covers:` lists the code it describes) and set its `checked:` front matter to today.
2. **Regenerate auto-maintained blocks when needed:** if architecture, MCP tools, or stats changed, run `npm run docs:generate` (pre-push aborts and commits regenerated blocks separately if stale).
3. **Verify cheap gates:** run `npm run preflight` (Tier 0: lint, `tsgo` typecheck, all `check:boundaries` including `check:docs` and `check:hygiene`, `cargo fmt --check`). Also run `npm run check:docs-freshness` if user-facing files moved.
4. **Stage only your task's files:** run `git status --short` first and add explicit paths. Never commit unrelated working-tree changes or untracked files.
5. **Commit with DCO sign-off:**
   ```bash
   git commit -s -m "<type>(<scope>): <concise summary>"
   ```
6. **Verify DCO and push:**
   - `node scripts/check-dco.mjs origin/main HEAD`
   - Run `npm run check:pre-push` or let the pre-push hook validate the branch before opening a PR.
