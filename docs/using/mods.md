---
covers:
  - apps/web/src/lib/mods
  - apps/web/src/features/settings/ui/mods-panel.tsx
  - apps/web/src/components/mod-page-screen.tsx
  - packages/mod-api
  - plugins/create-weaveforge-mod
checked: 2027-01-02
---
# Mods

A mod is a small add-on that someone wrote for WeaveForge. It can add a page,
a command, a Home card, a button on the ink bar, a right-click menu row, a way
to open a new kind of file, an importer, an exporter, or a drawing for a kind
of code block in your notes.

Mods live in your workspace, in `.weaveforge/mods/`, one folder per mod. They
travel with the workspace, so every computer that opens it has the same mods.

> **Only turn on mods you trust.** A mod is code from another person. It runs
> with the same access as the app itself, gated by the permissions declared in
> its `manifest.json` (`workspace:read`, `workspace:write`, `ui:theme`,
> `clipboard`, `ai`, and `network:<host>`). Every mod's required permissions
> are shown on its row in **Settings → Mods** and on `mods.weaveforge.org`.

## Turn mods on

1. Open **Settings**, then the **Mods** tab.
2. Tick **Allow community mods**. Until you do, no mod runs at all.
3. Tick each mod you want. A new mod is always off until you tick it.

Each mod shows its version, its author, what it **can use** (for example
`files:read` to read your workspace, `files:write` to suggest changes, or
`network:api.example.org` to reach one website) and whether it is running.
A mod that fails shows its error in red under its name; the rest of the app
keeps working. **Open** goes to the mod's page.

## Install a mod or Obsidian plugin

In **Settings → Mods**, under **Install a mod or Obsidian plugin**:

- **Install from GitHub**: type any WeaveForge mod or Obsidian community plugin
  repository as `owner/repo` or paste its address, then click the button.
  WeaveForge downloads `manifest.json`, `main.js`, and optional `styles.css`
  from the latest release (or default branch).
- **Install from folder**: pick a local mod or Obsidian plugin folder containing
  `manifest.json` and `main.js`.
- **Browse mods.weaveforge.org**: search the community catalog and inspect
  required permissions before installing.

### Obsidian community plugins

WeaveForge natively detects standard Obsidian plugin manifests and runs their
CommonJS `main.js` bundles through an in-process `obsidian` compatibility layer
(supporting `Plugin`, `PluginSettingTab`, `Setting`, `Modal`, `Notice`,
`app.vault`, `app.workspace`, `app.metadataCache`, commands, status bar items,
markdown code block processors, and `@codemirror/*` modules).

- Obsidian plugins appear with an **Obsidian plugin** badge on their row in
  **Settings → Mods**.
- When an Obsidian plugin registers a settings tab (`addSettingTab`), click
  **Configure** on its row to open its settings dialog.

Either way the mod is copied into `.weaveforge/mods/<its id>/` and starts off.
Tick it to turn it on. You can also copy a mod's folder into
`.weaveforge/mods/` yourself; in the desktop app it shows up on its own, and
elsewhere after **Reload mods**.

To remove a mod, untick it, then delete its folder from `.weaveforge/mods/`.

## Where mods show up

| A mod adds | You find it |
| --- | --- |
| A page | In the sidebar under **Mods** (desktop), and from **Open** in Settings → Mods |
| A command | In the search box (Ctrl+K, ⌘K on a Mac), and on its own keys if the mod gives it some |
| A palette provider | Dynamic rows in the Ctrl+K / ⌘K search palette as you type |
| A Home card | On Home, under the usual cards |
| A side panel | Beside the reader, notes, papers, experiments, plan, logbook, report, or graph |
| A detail section | Inside a paper, note, experiment, milestone, or report section record |
| A status bar item | In the workspace editor status bar |
| A theme | In **Settings → Appearance** (requires `ui:theme`) |
| A toolbar button | On the ink bar or screen toolbars |
| A right-click row | In the right-click menu of what the mod names |
| An exporter | In a note card's menu, as "Export as …"; the file downloads |
| An importer | In the Notes menu, as "Import …"; the file becomes a new note |
| A file view | When you open a file with that ending |
| A code block drawing | In a note's reading view, in place of a ```` ``` ```` block of that language |

## Make your own mod

A mod is a folder with three files:

- `manifest.json` says who the mod is:

  ```json
  {
    "id": "my-mod",
    "name": "My mod",
    "version": "0.1.0",
    "minAppVersion": "0.9.14",
    "permissions": [],
    "platforms": ["desktop", "web", "phone"],
    "entry": "main.js"
  }
  ```

  The `id` must match the folder name: 2 to 64 lowercase letters, digits or
  dashes. `permissions` lists any of `files:read`, `files:write`, `clipboard`,
  `ai` and `network:<host>`.
- `main.js` is plain JavaScript. It exports `onload(api)`, which registers what
  the mod adds. Everything it registers is removed when the mod is turned off.
- `styles.css` (optional) is loaded with the mod and removed with it.

The quickest start is the template. From a copy of the WeaveForge repository:

```bash
node plugins/create-weaveforge-mod/bin/create.mjs my-mod --into <workspace>/.weaveforge/mods
```

Add `--from word-count`, `--from bar-chart` or `--from plain-text-export` to
start from one of the examples instead:

- **word-count** adds a page that counts the words of pasted text.
- **bar-chart** draws a ```` ```bars ```` code block with one `label: number`
  per line as bars.
- **plain-text-export** adds "Export as Plain text" to a note's menu.

Inside `onload`, `api` has direct access to every WeaveForge domain (gated by manifest permissions):

| Part | What it does |
| --- | --- |
| `api.papers`, `api.notes`, `api.canvases` | Direct read/write CRUD for papers (including PDF attachments & annotations), notes, and canvases (`workspace:read` / `workspace:write`) |
| `api.readingLists`, `api.relations`, `api.tags` | Manage reading lists, paper graph relations, and tags |
| `api.experiments`, `api.plan`, `api.logbook`, `api.report` | Direct CRUD for experiments/metrics, milestones, logbook entries, and report sections |
| `api.projects`, `api.search`, `api.workspace` | Switch/list projects, search the workspace, and read/write workspace files (`.weaveforge/local/` secrets are always blocked) |
| `api.ui` | `registerPage`, `registerCommand`, `registerHomeCard`, `registerSidePanel`, `registerDetailSection`, `registerPaletteProvider`, `registerStatusBarItem`, `registerToolbarButton`, `registerContextMenu`, `navigate`, `toast`, `openModal` |
| `api.themes` | `register` custom Light or Dark themes (`ui:theme`) |
| `api.events` | `on` workspace lifecycle events (`paper:created`, `note:saved`, `experiment:updated`, `plan:updated`, `logbook:created`, `report:updated`, `project:switched`, `route:changed`, etc.) |
| `api.network` | Permission-checked `fetch` (`network:<host>`) |
| `api.files` | `registerView`, `registerImporter`, `registerExporter` |
| `api.markdown` | `registerCodeBlock` |
| `api.tools.call(name, input)` | Interoperate with AI assistant / MCP tools |
| `api.settings` | `get` and `set` for the mod's own settings, kept in the workspace settings file |

The full list of types is in `packages/mod-api/src/api.ts`.

## Limits

- Mods are not sandboxed; see the warning above.
- The **Mods** group in the sidebar is on desktop only. On a phone, open a
  mod's page from Settings → Mods.
