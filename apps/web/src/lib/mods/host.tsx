"use client";

import { createElement, useEffect, useRef } from "react";
import type { AiToolName } from "@weaveforge/core";
import type { ModHost, Mount } from "@weaveforge/mod-api";

import { codeBlockRendererRegistry } from "@/lib/code-block-renderers";
import {
  commandRegistry,
  contextMenuRegistry,
  exporterRegistry,
  homeCardRegistry,
  importerRegistry,
  modPageRegistry,
  sidePanelRegistry,
  toolbarButtonRegistry,
} from "@/lib/contributions";
import { type FileViewProps, fileViewRegistry } from "@/lib/file-views";

/** What the host needs from the rest of the app; the registries it owns. */
export interface ModHostDeps {
  callTool(name: AiToolName, input: Record<string, unknown>): Promise<unknown>;
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): void;
  reportError(modId: string, error: unknown): void;
}

/** An empty box a mod fills on mount and cleans up when it goes away. */
export function ModMount<Ctx>({ mount, ctx }: { mount: Mount<Ctx>; ctx: Ctx }) {
  const ref = useRef<HTMLDivElement>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cleanup = mount(el, ctxRef.current);
    return () => {
      if (typeof cleanup === "function") cleanup();
      el.replaceChildren();
    };
  }, [mount]);
  return createElement("div", { ref, className: "mod-mount" });
}

/**
 * The mod API's host over the app's registries: what a mod registers shows up
 * where the built-in contributions do. Mount-style contributions become React
 * components that hand the mod an empty box.
 */
export function createAppModHost(deps: ModHostDeps): ModHost {
  const box = (mount: Mount) =>
    function ModBox() {
      return createElement(ModMount<void>, { mount, ctx: undefined });
    };
  return {
    callTool: deps.callTool,
    getSetting: deps.getSetting,
    setSetting: deps.setSetting,
    reportError: deps.reportError,
    registerCommand: (c) => commandRegistry.register(c),
    registerContextMenu: (m) => contextMenuRegistry.register(m),
    registerToolbarButton: (b) => toolbarButtonRegistry.register(b),
    registerHomeCard: (c) => homeCardRegistry.register({ id: c.id, label: c.label, render: box(c.mount) }),
    registerSidePanel: (p) => sidePanelRegistry.register({ id: p.id, where: p.where, label: p.label, render: box(p.mount) }),
    registerPage: (p) => modPageRegistry.register({ id: p.id, label: p.label, mount: (el) => p.mount(el, undefined) }),
    registerView: (v) => {
      // The view mounts once per file; `text` is the body it opened with.
      function ModFileView({ doc, onSave }: FileViewProps) {
        const ctx = { path: doc.path, text: doc.body, save: async (text: string) => void (await onSave(text, doc.body)) };
        return createElement(ModMount<typeof ctx>, { key: doc.path, mount: v.mount, ctx });
      }
      return fileViewRegistry.register({ id: v.extension.toLowerCase(), label: v.label, component: ModFileView });
    },
    registerImporter: (i) => importerRegistry.register(i),
    registerExporter: (e) => exporterRegistry.register(e),
    registerCodeBlock: (b) => codeBlockRendererRegistry.register({ id: b.language, render: b.render }),
  };
}
