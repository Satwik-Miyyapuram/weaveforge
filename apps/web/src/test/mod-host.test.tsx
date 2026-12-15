/**
 * The app's side of the mod API: a mod's register calls land in the app's
 * registries, and the disposer each returns takes the entry out again.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { hasCodeBlockRenderer } from "../lib/code-block-renderers";
import { commandRegistry, exporterRegistry, homeCardRegistry, importerRegistry, modPageRegistry, sidePanelRegistry } from "../lib/contributions";
import { fileViewFor } from "../lib/file-views";
import { createAppModHost } from "../lib/mods/host";

function host() {
  const settings = new Map<string, unknown>();
  const errors: string[] = [];
  const tools: string[] = [];
  const h = createAppModHost({
    async callTool(name) {
      tools.push(name);
      return "done";
    },
    getSetting: (key) => settings.get(key),
    setSetting: (key, value) => void settings.set(key, value),
    reportError: (modId, error) => void errors.push(`${modId}: ${String(error)}`),
  });
  return { h, settings, errors, tools };
}

test("a command lands in the command registry until its disposer runs", () => {
  const { h } = host();
  const off = h.registerCommand({ id: "m:hello", label: "Hello", run() {} });
  assert.ok(commandRegistry.list().some((c) => c.id === "m:hello"));
  off();
  assert.ok(!commandRegistry.list().some((c) => c.id === "m:hello"));
});

test("a file view opens files of its extension and renders the box the mod fills", () => {
  const { h } = host();
  const off = h.registerView({ extension: ".kanban", label: "Kanban", mount() {} });
  const view = fileViewFor({ kind: "vault_page", path: "Board.KANBAN" });
  assert.equal(view?.label, "Kanban");
  const doc = { kind: "vault_page", id: "1", title: "Board", path: "Board.kanban", body: "x" };
  const html = renderToStaticMarkup(createElement(view!.component, { doc, documents: [doc], onSave: () => {}, onOpen: () => {} }));
  assert.match(html, /class="mod-mount"/);
  off();
  assert.equal(fileViewFor({ kind: "vault_page", path: "Board.kanban" }), undefined);
});

test("a code block renderer takes its language", () => {
  const { h } = host();
  const off = h.registerCodeBlock({ language: "chart-x", render() {} });
  assert.ok(hasCodeBlockRenderer("chart-x"));
  off();
  assert.ok(!hasCodeBlockRenderer("chart-x"));
});

test("home cards and side panels render a box the mod fills", () => {
  const { h } = host();
  const offCard = h.registerHomeCard({ id: "m:card", label: "Card", mount() {} });
  const offPanel = h.registerSidePanel({ id: "m:panel", where: "notes", label: "Panel", mount() {} });
  const card = homeCardRegistry.list().find((c) => c.id === "m:card");
  const panel = sidePanelRegistry.list().find((p) => p.id === "m:panel");
  assert.match(renderToStaticMarkup(createElement("div", null, card!.render())), /class="mod-mount"/);
  assert.match(renderToStaticMarkup(createElement("div", null, panel!.render())), /class="mod-mount"/);
  offCard();
  offPanel();
  assert.equal(homeCardRegistry.list().find((c) => c.id === "m:card"), undefined);
});

test("pages, importers and exporters go to their registries", () => {
  const { h } = host();
  const mounted: unknown[] = [];
  const offs = [
    h.registerPage({ id: "m:page", label: "Page", mount: (el) => void mounted.push(el) }),
    h.registerImporter({ id: "m:csv", label: "CSV", extensions: [".csv"], import: async (f) => ({ title: f.name, body: f.text }) }),
    h.registerExporter({ id: "m:txt", label: "Text", extension: ".txt", export: (n) => n.body }),
  ];
  const page = modPageRegistry.list().find((p) => p.id === "m:page");
  page!.mount("EL" as unknown as HTMLElement);
  assert.deepEqual(mounted, ["EL"]);
  assert.ok(importerRegistry.list().some((i) => i.id === "m:csv"));
  assert.ok(exporterRegistry.list().some((e) => e.id === "m:txt"));
  for (const off of offs) off();
  assert.equal(modPageRegistry.list().length + importerRegistry.list().length + exporterRegistry.list().length, 0);
});

test("tools, settings and errors pass through to the app", async () => {
  const { h, settings, errors, tools } = host();
  assert.equal(await h.callTool("search_workspace", { query: "x" }), "done");
  h.setSetting("mods.m.k", 1);
  assert.equal(h.getSetting("mods.m.k"), 1);
  h.reportError("m", "bad");
  assert.deepEqual(tools, ["search_workspace"]);
  assert.deepEqual([...settings.keys()], ["mods.m.k"]);
  assert.deepEqual(errors, ["m: bad"]);
});
