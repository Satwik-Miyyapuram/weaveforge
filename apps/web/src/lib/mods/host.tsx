"use client";

import { createElement, useEffect, useRef } from "react";
import type { AiToolName } from "@weaveforge/core";
import type { ModDetailContext, ModHost, Mount } from "@weaveforge/mod-api";

import { codeBlockRendererRegistry } from "@/lib/code-block-renderers";
import {
  commandRegistry,
  contextMenuRegistry,
  detailSectionRegistry,
  exporterRegistry,
  homeCardRegistry,
  importerRegistry,
  modPageRegistry,
  paletteProviderRegistry,
  sidePanelRegistry,
  statusBarItemRegistry,
  themeRegistry,
  toolbarButtonRegistry,
} from "@/lib/contributions";
import { type FileViewProps, fileViewRegistry } from "@/lib/file-views";
import { goToRoute } from "@/lib/parts";
import { showToast } from "@/lib/toast";
import type { ThemeConfig } from "@/lib/theme/theme";

import { createModDomainApis } from "./domain-bridge";
import { onModEvent } from "./mod-events";
import { openModModal } from "./mod-modal-store";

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
 * The mod API's host over the app's registries and domain facades: what a mod
 * registers shows up where the built-in contributions do, and direct domain
 * calls run against the active container.
 */
export function createAppModHost(deps: ModHostDeps): ModHost {
  const box = (mount: Mount) =>
    function ModBox() {
      return createElement(ModMount<void>, { mount, ctx: undefined });
    };
  const domains = createModDomainApis();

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
    registerDetailSection: (s) =>
      detailSectionRegistry.register({
        id: s.id,
        screen: s.screen,
        label: s.label,
        render: (ctx: ModDetailContext) => createElement(ModMount<ModDetailContext>, { key: ctx.id, mount: s.mount, ctx }),
      }),
    registerPaletteProvider: (p) => paletteProviderRegistry.register(p),
    registerStatusBarItem: (item) =>
      statusBarItemRegistry.register({
        id: item.id,
        align: item.align ?? "right",
        render: box(item.mount),
      }),
    registerTheme: (t) =>
      themeRegistry.register({
        id: t.id,
        label: t.label,
        config: t.config as unknown as ThemeConfig,
      }),
    navigate: (path) => {
      goToRoute(path, (to) => {
        if (typeof window !== "undefined") window.location.assign(to);
      });
    },
    toast: (message, action) => {
      showToast(message, action);
    },
    openModal: (options) => openModModal(options),
    onEvent: (event, handler) => onModEvent(event, handler),
    networkFetch: (url, init) => fetch(url, init),
    registerView: (v) => {
      // The view mounts once per file; refs keep `save` passing the latest base
      // body and `onSave` callback across repeated saves so CAS does not reject save #2+.
      function ModFileView({ doc, onSave }: FileViewProps) {
        const bodyRef = useRef(doc.body);
        const onSaveRef = useRef(onSave);
        bodyRef.current = doc.body;
        onSaveRef.current = onSave;
        const ctx = {
          path: doc.path,
          text: doc.body,
          save: async (text: string) => {
            await onSaveRef.current(text, bodyRef.current);
            bodyRef.current = text;
          },
        };
        return createElement(ModMount<typeof ctx>, { key: doc.path, mount: v.mount, ctx });
      }
      return fileViewRegistry.register({ id: v.extension.toLowerCase(), label: v.label, component: ModFileView });
    },
    registerImporter: (i) => importerRegistry.register(i),
    registerExporter: (e) => exporterRegistry.register(e),
    registerCodeBlock: (b) => codeBlockRendererRegistry.register({ id: b.language, render: b.render }),
    ...domains,
  };
}
