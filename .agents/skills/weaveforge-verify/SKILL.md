---
name: weaveforge-verify
description: >-
  Runs WeaveForge's tiered verification gates, scoped unit tests, Rust gates,
  WeaveForge Dev incremental refreshes, desktop Playwright E2E sweeps, and CDP
  inspections. Use when verifying code changes, debugging desktop UI behavior,
  or preparing a batch of edits for commit.
---

# WeaveForge Verification Workflow

Read [`../../testing.md`](../../testing.md) for full command tables, build flags, and sweep knobs.

## Steps

1. **Batch edits first**, then run cheap gates before heavy builds (only Rust builds and full suites take `%TEMP%\wf-build-lock\owner.txt`).
2. **Tier 0 (no lock):** run `npm run preflight` from the repo root. Fix all reported failures in one batch (`WF_PREFLIGHT_JOBS=1` lowers RAM).
3. **Tier 1 (no lock):** run scoped unit tests for touched areas:
   - Web: `cd apps/web && node ./scripts/run-tests.mjs src/features/<name>`
   - Core: `cd packages/core && node --import tsx --test test/<path>.test.ts`
   - Rust: `cargo test -p <crate> -j1`
   - Shell bridge: `npm run test:bridge`
   For bug fixes, confirm the new test fails on the old code before passing on the fix.
4. **Tier 2 (lock, once per batch):** run `npm run check:rust -- --local` (when touching Rust) or `npm run check:pre-push` before pushing.
5. **Tier 3 (lock, desktop changes only):** refresh WeaveForge Dev (never the installed app):
   - `node scripts/dev-refresh.mjs --out <dev folder>` (close Dev first if the shell changed)
   - `cd apps/web && npm run test:e2e:desktop` (keep `-c playwright.desktop.config.ts` when running a subset)
   - If a user found a bug the sweep missed, add a class-level check in `apps/web/e2e-desktop/sweep-checks.ts` first.
6. **CDP inspection (optional):** copy the helper from [`references/cdp-helper.md`](references/cdp-helper.md) into your scratchpad (never commit it). For memory/layer checks, run `node scripts/perf/memory.mjs`, `node scripts/perf/budget.mjs [--idle]`, or `node scripts/perf/input-budget.mjs key|pen`.

## Report

Paste exact script output (counts, rects, before/after), attach screenshots when visual, and list which checks ran vs were skipped.
