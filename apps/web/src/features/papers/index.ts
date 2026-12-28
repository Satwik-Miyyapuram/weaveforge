/**
 * Public API of the papers feature module (web half). Other modules and the app
 * shell import from here only — never from internal paths.
 */
export { PapersScreen } from "./ui/papers-list";
export { AddPaperForm } from "./ui/add-paper-form";
/**
 * The paper note's read renderer and its image markdown, for the workspace
 * editor: a paper tab there stores images the way `/papers` does and renders
 * them the same way, rather than growing a second `paperimg:` resolver.
 */
export { PaperMarkdown } from "./ui/paper-markdown";
export { paperHref, paperImageMarkdown } from "./lib/parts";
export { draftReadingLog } from "./application/parts-2";
/** Old (pre-0.9.8) paper id to path, for per-device records that still hold the old id. */
export { legacyPaperIds } from "./infrastructure/paper-id-map";
