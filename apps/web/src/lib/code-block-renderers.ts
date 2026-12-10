import { createRegistry } from "@/lib/contribution-registry";

/** Draws a fenced code block of language `id` (```id) in rendered markdown. */
export interface CodeBlockRendererContribution {
  id: string;
  /** Fills `el` from the block's source; the returned function cleans up. */
  render: (el: HTMLElement, source: string) => void | (() => void);
}

export const codeBlockRendererRegistry = createRegistry<CodeBlockRendererContribution>();

export function hasCodeBlockRenderer(
  lang: string,
  renderers: readonly CodeBlockRendererContribution[] = codeBlockRendererRegistry.list(),
): boolean {
  return lang !== "" && renderers.some((r) => r.id === lang);
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The empty element a renderer later fills; the source rides along as an attribute. */
export function codeBlockPlaceholder(lang: string, source: string): string {
  return `<div class="md-mod-block" data-lang="${escapeAttr(lang)}" data-source="${escapeAttr(source)}"></div>`;
}

/**
 * A fence's html: the placeholder when a renderer takes its language (the
 * info string's first word), else whatever `usual` gives.
 */
export function fenceHtml<T extends string | Promise<string>>(
  info: string,
  code: string,
  usual: () => T,
  renderers: readonly CodeBlockRendererContribution[] = codeBlockRendererRegistry.list(),
): T | string {
  const lang = info.trim().split(/\s+/)[0] ?? "";
  return hasCodeBlockRenderer(lang, renderers) ? codeBlockPlaceholder(lang, code) : usual();
}

/**
 * Runs each placeholder's renderer inside `root`; returns the cleanup. A
 * renderer that throws leaves its block showing the error, never the page.
 */
export function mountCodeBlocks(
  root: ParentNode,
  renderers: readonly CodeBlockRendererContribution[] = codeBlockRendererRegistry.list(),
): () => void {
  const cleanups: (() => void)[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(".md-mod-block")) {
    const renderer = renderers.find((r) => r.id === el.dataset.lang);
    if (!renderer) continue;
    try {
      const cleanup = renderer.render(el, el.dataset.source ?? "");
      if (typeof cleanup === "function") cleanups.push(cleanup);
    } catch (error) {
      el.textContent = `This block's renderer failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return () => {
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // A failed cleanup must not stop the others.
      }
    }
  };
}
