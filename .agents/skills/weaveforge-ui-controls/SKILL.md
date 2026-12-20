---
name: weaveforge-ui-controls
description: >-
  Guides safe changes to WeaveForge buttons, toolbars, controls, themes,
  density tokens, and layout or animation CSS in apps/web while keeping button
  guards, touch targets, and composited-layer budgets green. Use before editing
  any button, toolbar, theme, control, or animation CSS.
---

# WeaveForge UI Controls & Layers Workflow

Read [`../../ui-buttons.md`](../../ui-buttons.md) and [`../../ui-layers.md`](../../ui-layers.md) before editing.

## Steps

1. **Map to an existing cell or token.** Check the 30-cell table + `.wf-tool` in `ui-buttons.md`. If no existing cell or primitive fits, stop and ask the user before introducing anything new.
2. **Edit only the source-of-truth files:**
   - Cell looks, tones, sizes, motion: `apps/web/src/app/styles/states.css`
   - Density, padding, `--touch-min` tokens: `apps/web/src/app/styles/base.css`
   - Coarse-pointer 44px floor (`:root:not([data-desktop])`): `apps/web/src/app/styles/buttons.css`
   - React primitives: `apps/web/src/components/button.tsx`
   Never size a button per screen, hard-code button colors/padding, or loosen a guard.
3. **Run the unit guards** from `apps/web`:
   ```powershell
   node ./scripts/run-tests.mjs src/app/test/button-catalogue.test.ts src/app/test/button-cells.test.ts src/components/test/button.test.tsx src/app/styles/test/button-motion.test.ts src/app/styles/test/theme-button-contract.test.ts src/app/styles/test/button-screen-sizing.test.ts
   ```
4. **Run UI gates** from repo root:
   - `npm run check:ui`
   - `npm run check:contrast`
5. **Verify in WeaveForge Dev** (when visual, layout, or animation changes):
   - Refresh with `node scripts/dev-refresh.mjs --out <dev folder>`
   - Run `npm run test:e2e:desktop` (checks touch/spacing targets and per-tab layer budgets)
   - If animation/layer/input paths changed, run `node scripts/perf/budget.mjs` and `node scripts/perf/input-budget.mjs key|pen`.
6. **Update user docs** if the change is visible: update the covering `docs/using/` page and set `checked:` to today.
