"use client";

import { memo, useMemo, useState } from "react";
import { type VaultPage, type VaultPageSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { deletedMessage, removeLater, useHiddenKeys } from "@/lib/toast/index";
import { noteKey } from "./note-key";
import { InlineError } from "@/components/form-error";
import { EntityCard } from "@/components/entity-card";
import { EntityCardMenu } from "@/components/entity-card-menu";
import { PinnedPaperBadge } from "@/features/sharing";
import { ListPicker } from "@/features/reading-lists";
import { isHydratedPage, noteBodyText } from "@/lib/parts";
import { runNoteAction } from "./run-note-action";
import { readyCore } from "@/lib/rust-core";
import { useRegistry } from "@/components/contributed-ui";
import { exporterMenuItems, exporterRegistry } from "@/lib/contributions";
import { downloadBlob } from "@/lib/parts";
import { formatError } from "@/lib/format-error";
import { localOffset } from "@/lib/parts-1";

/**
 * Re-exported so the screens and panels that already imported them from here do
 * not have to change. The definitions moved to `@/lib/page-text` because a
 * second feature (the editor workspace) needs the same two functions, and a
 * shared helper under `features/vault/ui/` would make that import a
 * cross-feature `ui/` import.
 */
export { isHydratedPage, noteBodyText };

/**
 * Papers-style card for a note: title + excerpt; click opens the full note.
 * Memoised with an id-based `onOpen` so a tab switch skips cards whose props are unchanged.
 */
export const NoteCard = memo(function NoteCard({
  page,
  readOnly = false,
  isPinned = false,
  sharedByName,
  onOpen,
  onChanged,
}: {
  page: VaultPageSummary | VaultPage;
  readOnly?: boolean;
  isPinned?: boolean;
  sharedByName?: string;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  /** Why the last pin failed, shown on the card. */
  const [error, setError] = useState<string | null>(null);
  const hidden = useHiddenKeys().has(noteKey(page.id));
  // A canvas body is JSON Canvas: its card says what it is, not the raw JSON.
  const preview = page.kind === "canvas" ? "" : noteBodyText(page);
  const excerpt = page.kind === "canvas" ? "Canvas" : readyCore().cardSnippet(readyCore().readableText(preview));
  const tags = useMemo(() => readyCore().extractHashtags(preview), [preview]);
  const exporters = useRegistry(exporterRegistry);

  async function togglePin() {
    await runNoteAction(setBusy, setError, async () => {
      await getContainer().vault.manageVaultPage.update(page.id, { pinned: !page.pinned });
      onChanged();
    });
  }

  // Rule D-07: the card goes at once; the delete runs when the Undo toast closes.
  function remove() {
    removeLater({
      key: noteKey(page.id),
      message: deletedMessage(page.title, "Note"),
      remove: () => getContainer().vault.manageVaultPage.remove(page.id),
      onDeleted: onChanged,
    });
  }

  function unpin() {
    removeLater({
      key: noteKey(page.id),
      message: `"${page.title}" removed from your library`,
      remove: () => getContainer().sharing.unpinShared("vault_page", page.id),
      onDeleted: onChanged,
    });
  }

  if (hidden) return null;

  const open = () => onOpen(page.id);

  return (
    <>
      <EntityCard
        className="paper-card"
        onActivate={open}
        title={page.title}
        meta={page.updatedAt ? readyCore().formatAge(page.updatedAt, new Date().toISOString(), localOffset(page.updatedAt)) : undefined}
        badge={readOnly ? <PinnedPaperBadge ownerName={sharedByName} /> : undefined}
        tags={tags}
        tintTag={tags[0]}
        // One overflow menu instead of a delete icon and a share button on every
        // card in the grid; the body of the card opens the note.
        menu={
          readOnly && !isPinned ? undefined : (
            <EntityCardMenu
              resourceType="vault_page"
              resourceId={page.id}
              title={`Share: ${page.title}`}
              name={page.title}
              deleteDisabled={busy}
              deleteLabel={isPinned ? "Remove from library" : "Delete note"}
              onDelete={isPinned ? unpin : remove}
              extraItems={[
                ...(readOnly ? [] : [{ id: "pin", label: page.pinned ? "Unpin" : "Pin", disabled: busy, onSelect: () => void togglePin() }]),
                { id: "list", label: "Add to list", onSelect: () => {}, submenu: () => <ListPicker target={{ kind: "note", id: page.id }} /> },
                // Mods' exporters: the full note is read only when one is picked.
                ...exporterMenuItems(
                  exporters,
                  async () => {
                    const full = await getContainer().vault.getPage(page.id);
                    if (!full) throw new Error(`"${page.title}" could not be read.`);
                    return full;
                  },
                  (name, text) => downloadBlob(new Blob([text], { type: "text/plain" }), name),
                  (e) => setError(formatError(e)),
                ),
              ]}
            />
          )
        }
      >
        {excerpt ? <p className="entity-card-snippet">{excerpt}</p> : null}
        {error && <InlineError>{error}</InlineError>}
      </EntityCard>
    </>
  );
});
