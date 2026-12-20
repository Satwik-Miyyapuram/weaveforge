# Buttons and controls: rules

Changing a rule below needs the user's OK first (update this file in the same PR as the code).

## The system

| Part | Allowed values | Classes |
| --- | --- | --- |
| Look | primary, default, ghost | `.wf-primary`, none, `.wf-ghost` |
| Tone | normal, danger | none, `.wf-danger` |
| Size | sm, default, lg | `.wf-sm`, none, `.wf-lg` |
| Shape | text, square icon | none, `.wf-icon` |
| Toolbar tool | one size, no look | `.wf-tool` |

A button is `.wf-btn` plus at most one look, one tone, one size, and one shape. `classifyButton` in `apps/web/e2e/helpers/button-cells.mjs` enforces **30 cells** (text: 3 looks × 2 tones × 3 sizes = 18; icon: ghost or primary × 2 tones × 3 sizes = 12) plus `.wf-tool`. Anything else returns `null` and fails the guard.

- **Danger is a tone, not a look:** red fill on primary; red ink on default, ghost, and icon.
- **`.wf-icon`** is square (width = height), ghost unless paired with `.wf-primary`.
- **`.wf-tool`** takes no other `wf-` class (no look, tone, or size).
- **React primitives** (`apps/web/src/components/button.tsx`): `Button` (`variant`, `size`), `IconButton` / `IconLink` (`tone`, `size`), `CloseButton`, `MoreButton`. `ButtonSize` currently exposes `"default" | "sm"`; `variant="link"` renders `.wf-link` (not a button cell).
- **Retired names:** listed in `RETIRED` in `apps/web/src/app/test/button-catalogue.test.ts` (e.g. `wf-danger-ghost`, `wf-soft`, `btn-*`). `.wf-lg` is **active**, not retired.

## Never do

1. Add a new look, tone, size, or shape class.
2. Add a one-off button class or style a button by screen selector; fix the token or cell instead.
3. Hard-code button padding, height, width, or color outside cell rules in `apps/web/src/app/styles/states.css`. Use `--control-sm` / `--control-lg`, `--control-pad-sm` / `--control-pad`, `--wf-bg` / `--wf-fg` / `--wf-bd`.
4. Set `height` on a text button — use `min-height`. Only square cells (`.wf-icon`, `.wf-tool`) set `height` in `states.css`.
5. Make a separate phone button set; tokens adapt per viewport and density in `apps/web/src/app/styles/base.css`.
6. Write a bare `<button>` with hand-made styles; use a primitive (review-only check).
7. Add aliases for retired classes; update callers.
8. Set `min-height: 0`, `min-width: 0`, or fixed size on a button/tool inside `@media (pointer: coarse)`, or add `!important` to a button/tool min size anywhere outside `apps/web/src/app/styles/buttons.css`.
9. Disable, skip, or loosen any guard below to make a test pass.

## Touch

Under `@media (pointer: coarse)`, `:root:not([data-desktop])` in `apps/web/src/app/styles/buttons.css` enforces a `44px` (`--touch-min`) `!important` floor on `.wf-btn`, `.wf-btn.wf-sm`, and `.wf-tool` (and `min-width` on `.wf-icon` and `.wf-tool`). Pen laptops running the desktop app keep desktop sizes. Do not raise `--touch-min` without user approval. No invisible `::after` hit boxes (review-only).

`COARSE_EXEMPT` (`apps/web/e2e/helpers/button-cells.mjs`): `.wf-chip-x`, `.wf-swatch`, `.wf-check`, `.wf-radio` skip the 44px floor only. G5 still enforces 24 × 24 px (WCAG 2.5.8 spacing exception modelled for the 24px bar only; check/radio measured with `<label>`).

## Sizes and density (`apps/web/src/app/styles/base.css`)

| Density | `.wf-sm` | default |
| --- | --- | --- |
| Compact | 24px | 32px |
| Default | 28px | 36px |
| Comfortable | 36px | 44px |

`.wf-lg` is `calc(var(--control-lg) + 8px)` (`states.css`). On Default density only, narrow screens (`< 900px` wide) use `32px / 40px`, and narrow + short (`< 741px` tall) use `28px / 36px`. Change sizes only in `base.css`.

## Themes and mods

- Themes paint buttons; they never size them.
- Theme slots: `THEME_COLOR_KEYS`, `THEME_FONT_KEYS`, `THEME_RADIUS_KEYS` (`packages/core/src/features/settings/domain/parts.ts`).
- Neither themes nor mods may override `--control-sm`, `--control-md`, `--control-lg`, `--control-pad`, `--control-pad-sm`, or `--touch-min` (`--control-radius` / `--control-radius-sm` are themeable). Enforced for themes by `theme-button-contract.test.ts`; review mod `styles.css` by hand.
- **Stable class API** (frozen from 0.9.14): `.wf-btn`, `.wf-primary`, `.wf-ghost`, `.wf-icon`, `.wf-danger`, `.wf-sm`, `.wf-lg`, `.wf-tool`. Renaming or removing one breaks user mods and needs user approval + release note.

## Where things live

| What | File |
| --- | --- |
| Button CSS (source; edit directly) | `apps/web/src/app/styles/states.css` |
| Coarse-pointer floor | `apps/web/src/app/styles/buttons.css` |
| Size, padding, `--touch-min` tokens | `apps/web/src/app/styles/base.css` |
| React primitives | `apps/web/src/components/button.tsx` |
| Cell classifier & `COARSE_EXEMPT` | `apps/web/e2e/helpers/button-cells.mjs` |

## Guards

Run unit guards from `apps/web` with `node ./scripts/run-tests.mjs <paths>`:

| Rule | Guard |
| --- | --- |
| Catalogue classes only; single look; retired names gone from code and CSS | `apps/web/src/app/test/button-catalogue.test.ts` |
| All cells classify; off-system classes return `null` | `apps/web/src/app/test/button-cells.test.ts` |
| Primitives land on one cell and reject `className` / `style` | `apps/web/src/components/test/button.test.tsx` |
| Coarse floor `!important`, danger on all looks, token sizing, square icons | `apps/web/src/app/styles/test/button-motion.test.ts` |
| Slot-only theme leaves no button var undefined; size tokens stripped | `apps/web/src/app/styles/test/theme-button-contract.test.ts` |
| No per-screen button sizing (`BASELINE` may only shrink; delete rules, never edit); no extra `!important` min size; fixed `height` only on `.wf-icon`/`.wf-tool` | `apps/web/src/app/styles/test/button-screen-sizing.test.ts` |
| 24px (2.5.8 spacing) and 44px touch targets on real screens | `apps/web/e2e/helpers/design-guards.ts`, `apps/web/e2e/design-guards-self.spec.ts`, `npm run test:e2e:desktop` |
