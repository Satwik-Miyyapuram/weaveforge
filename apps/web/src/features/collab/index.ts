/**
 * Public API of the collab feature module (web half).
 */
export { CollabBodyHost } from "./ui/collab-body-host-lazy";
export { CollaborativeMarkdownEditor } from "./ui/collaborative-markdown-editor-lazy";
export { DocumentPresence } from "./ui/presence-avatars";
export { useDocumentComments } from "./ui/use-document-comments";
export type { DocumentComments } from "./application/parts";
export type { SaveBody } from "./application/parts";
export { hasPendingBodySave } from "./application/parts";
