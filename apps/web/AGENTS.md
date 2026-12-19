# apps/web

Next.js static export + desktop UI.

- **Test:** `npm run test:web` from root, or scoped `node ./scripts/run-tests.mjs src/features/<name>` from `apps/web`. Tests live in a `test/` folder beside each feature (enforced by `check:hygiene`).
- **Typecheck:** `npm run typecheck --workspace @weaveforge/web` (`tsgo`).
- **Buttons, controls & themes:** read `../../.agents/ui-buttons.md` before editing.
- **Layers & memory budgets:** see `../../.agents/ui-layers.md`.
- **Previews & desktop shell:** web preview servers live in `.claude/launch.json`; Tauri desktop shell behavior is verified in WeaveForge Dev (`../../.agents/testing.md`).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
