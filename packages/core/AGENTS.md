# packages/core

Domain logic, no UI.

- **Test:** `npm run test:core` from root, or one file: `node --import tsx --import ./test/preload-rust.mts --test test/<path>.test.ts` from `packages/core` (`test/` mirrors `src/` — enforced by `check:hygiene`).
- **Typecheck:** `npm run typecheck --workspace @weaveforge/core` (`tsgo`).
