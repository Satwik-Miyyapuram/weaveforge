# Buttons and controls: rules

Decisions approved 2026-12-12. Changing a rule below needs the user's OK
first. Write the change into a plan, get it approved, then edit this file in
the same PR as the code.

## Why this file exists

The button UI has been rewritten 3–4 times. Each time, one-off classes, extra
sizes and per-screen padding crept back in. These rules stop that. If a task
seems to need a break from them, stop and ask. Do not "just add one class".

## The system

| Part | Allowed values | Classes |
| --- | --- | --- |
| Look | primary, default, ghost | `.wf-primary`, none, `.wf-ghost` |
| Tone | normal, danger | none, `.wf-danger` |
| Size | sm, default, lg | `.wf-sm`, none, `.wf-lg` |
| Shape | text, square icon | none, `.wf-icon` |
| Toolbar tool | one size, no look | `.wf-tool` |

A button is `.wf-btn` plus at most one look, one tone, one size and one shape.
That gives 20 button cells (text: 3 looks × 2 tones × 2 sizes = 12; icon:
ghost or primary × 2 tones × 2 sizes = 8) plus the tool. Anything outside them
is a bug. `classifyButton` in
`apps/web/e2e/helpers/button-cells.mjs` is the rule in code: it returns the
cell, or `null` when the classes are off the system.

- **Danger is a tone, not a look.** It works on every look. On primary it sets
  the red fill; on default, ghost and icon it sets only the red ink.
- **`.wf-icon`** is square (width = height). It is ghost unless it also says
  `.wf-primary`.
- **`.wf-tool`** takes no other `wf-` class: no look, no tone, no `.wf-sm`.
- **Retired:** `.wf-lg`, `.wf-md`, `wf-danger-ghost` (`RETIRED` in
  `button-catalogue.test.ts`). Never bring them back.

In React, use the primitives in `apps/web/src/components/button.tsx`:
`Button` (`variant`, `size`), `IconButton` / `IconLink` (`tone`, `size`),
`CloseButton`, `MoreButton`. They pick the classes. Add a variant there only
through a plan change.

## Never do

1. Add a new look, tone, size or shape class.
2. Add a one-off button class (`.my-screen-btn`, `.foo-action`), or style a
   button by screen (`.add-form > .wf-primary { padding … }`). Fix the token or
   the cell instead.
3. Hard-code button padding, height, width or colour outside the cell rules
   in `states.css`. Use the tokens: `--control-sm` / `--control-lg`,
   `--control-pad-sm` / `--control-pad`, `--wf-bg` / `--wf-fg` / `--wf-bd`.
4. Set `height` on a text button. Use `min-height`, so a bigger font grows
   the button instead of clipping it. Only the square cells (`.wf-icon`,
   `.wf-tool`) set `height`, in `states.css`; the coarse floor's `min-height`
   still wins over it.
5. Make a separate phone button set. Phone uses the same classes; the tokens
   change per screen size and density (`base.css`).
6. Write a plain `<button>` with hand-made styles. Use a primitive. (Review
   only: the sizing guard sees `.wf-*` button classes, not a screen class on a
   bare `<button>`.)
7. Add an alias for a retired class "for compatibility". Change the caller.
8. Set `min-height: 0`, `min-width: 0` or a fixed size on a button or tool
   inside `@media (pointer: coarse)`, or give a button or tool `min-height` /
   `min-width` with `!important` anywhere. Only the floor in `buttons.css` may
   do that; a second `!important` rule could beat it, so the guard fails on
   any other. Do not fight the floor with a stronger selector.
9. Turn off, skip or loosen a guard below to make a test pass.

## Touch

Under a coarse pointer, every `.wf-btn` (any size) is at least 44px tall and a
text button gets its width from label plus padding; `.wf-icon` and `.wf-tool`
are at least 44 × 44 px (`--touch-min`, `base.css`), visibly. The G5 guard asks
44 × 44 of every non-exempt `.wf-btn` and `.wf-tool` visible on screen (2.5.5,
Apple); it does not scroll to off-screen ones. No invisible `::after` hit boxes (review only, unguarded).
The rule lives in `buttons.css` and is `!important`, so a screen's own
`min-height` cannot shrink a target under a finger. It is the only `!important`
min size on a button (rule 8).

Why 44px:

- WCAG 2.2 SC 2.5.8 Target Size (Minimum, AA) asks 24 × 24 CSS px, or enough
  spacing. SC 2.5.5 Target Size (Enhanced, AAA) asks 44 × 44 CSS px.
- Apple HIG: hit targets at least 44 × 44 pt.
- Material Design: touch targets at least 48 × 48 dp (about 9 mm).

44px meets 2.5.5 and Apple's guideline. It is 4px under Material's 48dp; that
gap was accepted on 2026-12-12 (one set of sizes for desktop and phone), so do
not raise `--touch-min` without a plan change.

Exempt (`COARSE_EXEMPT` in `apps/web/e2e/helpers/button-cells.mjs`): `.wf-chip-x`,
`.wf-swatch`, `.wf-check`, `.wf-radio`. They skip the 44px floor only. G5
still asks 24 × 24 of every pressable thing (2.5.8), with these limits:

- A swatch is 26px, but 22px inside menus and popovers (`states.css`), so
  there it relies on 2.5.8's spacing exception.
- A check or radio is measured with its `<label>`.
- `.wf-chip-x` is a 16px box and relies on the spacing exception.

G5 models that exception for the 24px bar: an undersized target passes when a
24px circle on its centre touches no other target (a parent or child target
counts) and its centre is at least 24px from any other undersized target's
centre. The 44px bar (2.5.5) has no spacing exception. So keep the gap between
swatches and the chip's padding. Extend the exempt list only through a plan
change.

## Sizes and density

| Density (Settings) | `.wf-sm` | default |
| --- | --- | --- |
| Compact | 24px | 32px |
| Default | 28px | 36px |
| Comfortable | 36px | 44px |

On Default density only, a narrow screen (under 900px wide) uses 32px / 40px,
and a narrow, short one (also under 741px tall) uses 28px / 36px (`base.css`).
Compact and Comfortable keep their values on every screen. Under a coarse
pointer the 44px floor wins over all of these.
Change a size only in `base.css`, never on a screen.

## Themes and mods

- **A theme paints buttons; it never sizes them.**
- A theme (built-in, uploaded or mod) is the `THEME_COLOR_KEYS`,
  `THEME_FONT_KEYS` and `THEME_RADIUS_KEYS` slots
  (`packages/core/src/features/settings/domain/parts.ts`). `applyCustomTheme`
  sets only those. Buttons pick them up through the `--wf-*` vars at the top of
  `states.css`.
- Every var a button rule reads with no fallback must come from those slots or
  from a sheet that loads under every theme. A theme that sets only its slots
  must never leave a button var undefined.
- Mod CSS (`styles.css`) may also set shadow, border width and button font
  size, aimed only at the stable classes.
- Neither a theme nor a mod may set the size tokens: `--control-sm`,
  `--control-md`, `--control-lg`, `--control-pad`, `--control-pad-sm` and
  `--touch-min`. `--control-radius` / `--control-radius-sm` are shape, which a
  theme may paint. For a theme this is enforced: `applyCustomTheme` writes only the allowlisted slots
  (plus `--motion-scale`), and the theme-file test checks it. For mod
  `styles.css` it is a convention, unguarded; review mod CSS by hand.
- **Stable class API** (frozen from 0.9.14): `.wf-btn`, `.wf-primary`,
  `.wf-ghost`, `.wf-icon`, `.wf-danger`, `.wf-sm`, `.wf-tool`. Renaming or
  removing one breaks user mods; it needs a plan change and a release note.
  This and the `::after` ban are unguarded conventions, checked in review.

## Where things live

| What | File |
| --- | --- |
| Button CSS (looks, tones, sizes, motion) | `apps/web/src/app/styles/states.css` (the source; edit it directly) |
| Coarse-pointer floor | `apps/web/src/app/styles/buttons.css` |
| Size, padding and `--touch-min` tokens, per density | `apps/web/src/app/styles/base.css` |
| React primitives | `apps/web/src/components/button.tsx` |
| Cell rule in code | `apps/web/e2e/helpers/button-cells.mjs` (`classifyButton`) |

## What enforces this

All unit guards are `node:test` files. Run them from `apps/web` with
`node ./scripts/run-tests.mjs <paths>`.

| Rule | Guard |
| --- | --- |
| Only catalogue classes; one look; no look or `.wf-sm` on a tool; retired names gone from code and CSS | `apps/web/src/app/test/button-catalogue.test.ts` |
| Every look, tone, size and shape is a cell; off-system classes return `null` | `apps/web/src/app/test/button-cells.test.ts` |
| Every `variant`, `tone` and `size` of the primitives lands on one cell (`variant="link"` renders `.wf-link`, a text link, not a button cell) | `apps/web/src/components/test/button.test.tsx` |
| 44px floor on every size and on tools, `!important`; danger on every look; sizes from tokens; icons square | `apps/web/src/app/styles/test/button-motion.test.ts` |
| Primitives take no `className` or `style` (rules 2–4) | `apps/web/src/components/test/button.test.tsx` (type test) |
| A slot-only theme leaves no button var undefined; `applyCustomTheme` drops the size tokens from a theme | `apps/web/src/app/styles/test/theme-button-contract.test.ts` |
| No screen sets a button's height, width or padding (rules 2–4), checked on every look, tone, size and shape selector; logical props (`block-size`, `padding-inline-*`) included. The existing rules are a `BASELINE` of `file \| selector \| property` lines, counted, that may only shrink; their values are not checked, so never edit a baselined rule, delete it. Only the floor sets a button min size with `!important` (rule 8). In `states.css`, `buttons.css` and `base.css` only `.wf-icon` and `.wf-tool` set a fixed height (rule 4) | `apps/web/src/app/styles/test/button-screen-sizing.test.ts` |
| 24px (with 2.5.8 spacing) everywhere, 44px on real screens under touch, exempt list honoured | `smallTargets` in `apps/web/e2e/helpers/design-guards.ts`; its self-test in `apps/web/e2e/design-guards-self.spec.ts`; `npm run test:e2e:desktop` sweep |

If a rule here has no guard, add the guard before relying on the rule.

## Before you touch button CSS

1. Read this file.
2. Find the cell the change belongs to. If none fits, stop and ask.
3. Change a token or the cell rule, never a screen.
4. Run the guards above, then the Dev sweep (`testing.md`).
5. If the change is visible, update `docs/using/settings.md` (or the page that
   covers it) and set `checked:`.
