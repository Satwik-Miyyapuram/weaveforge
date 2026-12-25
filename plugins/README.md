# Plugins & Mods

This directory holds WeaveForge's shipped product plugins alongside deploy-time
plugin configuration guidance:

| Directory | What it is | Docs |
| --- | --- | --- |
| `weaveforge-research/` | Local stdio-to-loopback-HTTP MCP bridge (`mcp-server/index.mjs`) and research skill for Claude Code, Codex, and Gemini CLI (talks only to `127.0.0.1:27123/mcp`) | [`weaveforge-research/README.md`](weaveforge-research/README.md) · [`docs/building/mcp.md`](../docs/building/mcp.md) |
| `create-weaveforge-mod/` | Zero-dependency CLI scaffolder (`bin/create.mjs`), starter template, and example workspace mods (`word-count`, `bar-chart`, `plain-text-export`) | [`docs/using/mods.md`](../docs/using/mods.md) |

## Deploy-time plugins

### Enable a plugin

1. Edit `weaveforge.config.ts` at the repo root and list the plugin:

```ts
import { defineConfig } from "@weaveforge/core";
import { myPlugin } from "my-weaveforge-plugin";

export default defineConfig({
  plugins: [myPlugin()],
});
```

2. Generate the App Router stub (if missing):

```bash
npm run generate:routes
```

3. Redeploy / restart dev server.

### Integration plugins

Export a `WebWeaveForgePlugin` with `integrationManifests` from your package.
See [`docs/using/extensions.md`](../docs/using/extensions.md) and `apps/web/src/integrations/manifests/`.
