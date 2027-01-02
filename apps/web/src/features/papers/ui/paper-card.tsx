"use client";

import { memo, useCallback, useMemo, useState } from "react";
import { PAPER_STATUSES, type Paper, type PaperStatus, type PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { paperKey, removePaper } from "./remove-paper";
import { EntityCard } from "@/components/entity-card";
import { EntityCardMenu } from "@/components/entity-card-menu";
import { PaperCardThumbs } from "@/components/card-thumbs";
import { PinnedPaperBadge } from "@/features/sharing";
import { ListPicker } from "@/features/reading-lists";
import { StatusSelect } from "@/components/status-select";
import { removeLater, showToast } from "@/lib/toast/index";
import { readyCore } from "@/lib/rust-core";
import { copyPaperAs } from "./copy-paper";
import { runStatusChange } from "./status-change";
import { paperRowMenuItems, rowHasRemoteReader } from "./paper-row-menu";
import { getPaperPriority, readPaperLastPage, setPaperPriority, type ReadingPriority } from "../application/reading-priority";
import { useRouter } from "next/navigation";

/** Compact paper card in the grid; clicking opens the full note page. */
export const PaperCard = memo(function PaperCard({
  paper,
  readOnly = false,
  isPinned = false,
  sharedByName,
  onOpen,
  onReplace,
  onChanged,
}: {
  /**
   * The summary projection, which is what the list holds. Everything the card
   * paints — title, authors, year, status, tags, note snippet — is on it. The
   * two things that are not (`metadata` for thumbnails, and the row the delete
   * needs) are resolved where they are used: `PaperCardThumbs` guards on the
   * property, and `removePaper` re-reads the full row.
   */
  paper: PaperSummary | Paper;
  readOnly?: boolean;
  isPinned?: boolean;
  sharedByName?: string;
  onOpen: (id: string) => void;
  onReplace: (p: Paper) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const handleOpen = useCallback(() => onOpen(paper.id), [onOpen, paper.id]);

  function changeStatus(status: PaperStatus) {
    void runStatusChange(
      {
        setStatus: (id, st) => getContainer().papers.updatePaper.setStatus(id, st as PaperStatus),
        onReplace,
        notify: (message) => showToast(message),
        setBusy,
      },
      paper.id,
      status,
    );
  }

  const remove = () => removePaper(paper, { onDeleted: onChanged });

  // Rule D-07: the list hides the card at once; the unpin runs when the Undo toast closes.
  function unpin() {
    removeLater({
      key: paperKey(paper.id),
      message: `"${paper.title}" removed from your library`,
      remove: () => getContainer().sharing.unpinShared("paper", paper.id),
      onDeleted: onChanged,
    });
  }

  const authorsLine =
    paper.authors.length > 0
      ? `${paper.authors.slice(0, 3).join(", ")}${paper.authors.length > 3 ? " et al." : ""}`
      : "";

  const metaBits = [
    // A page name ("Catalog Page", "PDF Full Text") is not the paper's title;
    // saying so beats letting it pass for one. Opening the paper lets it be fixed.
    readyCore().isPlaceholderTitle(paper.title) ? "Title not found — open to set it" : null,
    authorsLine || null,
    paper.year != null ? String(paper.year) : null,
  ].filter(Boolean) as string[];

  const snippet = readyCore().cardSnippet(paper.summary ?? "");

  const [priority, setPriority] = useState<ReadingPriority>(() => getPaperPriority(paper.id));
  const lastPage = useMemo(() => readPaperLastPage(paper.id), [paper.id]);
  const fullMeta = [
    ...metaBits,
    ...(lastPage ? [`p. ${lastPage}`] : []),
    ...(priority === "high" ? ["★ High priority"] : priority === "low" ? ["Low priority"] : []),
  ];

  function togglePriority() {
    const next: ReadingPriority = priority === "high" ? "normal" : "high";
    setPaperPriority(paper.id, next);
    setPriority(next);
  }

  return (
    <EntityCard
      className="paper-card"
      tone={paper.status}
      onActivate={handleOpen}
      // Rows imported before titles were cleaned still carry the filename.
      title={readyCore().titleFromFileName(paper.title)}
      badge={readOnly ? <PinnedPaperBadge ownerName={sharedByName} /> : undefined}
      status={
        <StatusSelect
          value={paper.status}
          statuses={PAPER_STATUSES}
          disabled={readOnly || busy}
          onChange={(st) => void changeStatus(st)}
          label="Reading status"
        />
      }
      meta={fullMeta.length > 0 ? fullMeta.join(" · ") : undefined}
      tags={paper.tags}
      // Status stays on the card — it is the one control worth a tap, and the
      // reason the cards are scanned. Share, filing and delete are occasional
      // and move behind the kebab; the card body opens the paper.
      menu={
        readOnly && !isPinned ? undefined : (
          <EntityCardMenu
            resourceType="paper"
            resourceId={paper.id}
            title={`Share: ${paper.title}`}
            name={paper.title}
            deleteDisabled={busy}
            deleteLabel={isPinned ? "Remove from library" : "Delete paper"}
            onDelete={isPinned ? unpin : readOnly ? undefined : remove}
            extraItems={[
              ...paperRowMenuItems({
                hasReader: rowHasRemoteReader(paper),
                openNote: handleOpen,
                openReader: () => router.push(readyCore().buildLocusLink({ paperId: paper.id })),
                copyReference: () => void copyPaperAs("reference", paper, getContainer().papers),
                copyBibtex: () => void copyPaperAs("bibtex", paper, getContainer().papers),
              }).filter((i) => i.id !== "open-note"),
              ...(readOnly ? [] : [
                {
                  id: "priority",
                  label: priority === "high" ? "Remove high priority (this device)" : "Mark high priority (this device)",
                  onSelect: togglePriority,
                },
                { id: "list", label: "Add to list", onSelect: () => {}, submenu: () => <ListPicker target={{ kind: "paper", id: paper.id }} /> },
              ]),
            ]}
          />
        )
      }
    >
      <div className="card-body-row">
        {snippet ? <p className="entity-card-snippet">{snippet}</p> : null}
        <PaperCardThumbs paper={paper} />
      </div>
    </EntityCard>
  );
});
