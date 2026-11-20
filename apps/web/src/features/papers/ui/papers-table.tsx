"use client";

import { useMemo, useState, type MouseEvent } from "react";
import { PAPER_STATUSES, type Paper, type PaperStatus, type PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { OpenIcon } from "@/components/view-icons";
import { paperExternalLink } from "./paper-external-link";
import { StatusSelect, statusLabel } from "@/components/status-select";
import { SortHeader } from "@/components/sort-header";
import { Table } from "@/components/table";
import { Button, IconButton } from "@/components/button";
import { useProject } from "@/features/projects";
import { projectScopedKey, usePersistedState } from "@/lib/hooks/parts";
import { openContextMenu } from "@/components/context-menu-store";
import { runStatusChange } from "./status-change";
import { paperRowMenuItems, rowHasRemoteReader } from "./paper-row-menu";
import { copyPaperAs } from "./copy-paper";
import { showToast } from "@/lib/toast/index";
import { copyText } from "@/lib/toast/parts";
import { readyCore, typedCore } from "@/lib/rust-core";
import { useRouter } from "next/navigation";
import { DEFAULT_TABLE_SORT, sanitizeTableSort, type TableSort, type TableSortKey } from "./table-sort";
import { bulkPaperMenuItems, joinPaperTexts, runBulkStatus, toggleSelected } from "./papers-bulk";

/**
 * Tabular list — same chrome as experiments Compare (`cmp-table`).
 *
 * Reads the summary projection: the four sortable columns are title, first
 * author, year and status, all of which it carries, and the link column is
 * built from the identifiers it also carries. Nothing here needs a paper's
 * abstract, bibtex or metadata bag, so nothing here should ask for one.
 */
export function PapersTable({
  papers,
  isReadOnly,
  sharedOwnerName,
  onOpen,
  onReplace,
}: {
  papers: readonly (PaperSummary | Paper)[];
  isReadOnly: (id: string) => boolean;
  sharedOwnerName: (id: string) => string | undefined;
  onOpen: (id: string) => void;
  onReplace: (p: Paper) => void;
}) {
  type SortKey = TableSortKey;
  // Remembered per project, and read back through the sanitizer so a bad value falls back to the default.
  const projectId = useProject().current?.id;
  const [storedSort, setStoredSort] = usePersistedState<TableSort>(
    projectScopedKey("thesis.papers.sort", projectId),
    DEFAULT_TABLE_SORT,
  );
  const { key: sortKey, dir: sortDir } = sanitizeTableSort(storedSort);

  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  // Picks of papers no longer listed (deleted, filtered out) do not count.
  const picked = useMemo(() => papers.filter((p) => selected.has(p.id)).map((p) => p.id), [papers, selected]);

  async function bulkStatus(status: string) {
    const ids = picked;
    const { changed, failed, skipped } = await runBulkStatus(
      {
        setStatus: (id, st) => getContainer().papers.updatePaper.setStatus(id, st as PaperStatus),
        onReplace,
        isReadOnly,
      },
      ids,
      status,
    );
    const parts = [`Updated ${changed} paper${changed === 1 ? "" : "s"}`];
    if (skipped) parts.push(`${skipped} shared skipped`);
    if (failed) parts.push(`${failed} failed`);
    showToast(parts.join("; "));
  }

  async function bulkBibtex() {
    const papersApi = getContainer().papers;
    const text = await joinPaperTexts(picked, async (id) => {
      const full = await papersApi.getPaper(id);
      return full ? readyCore().paperToBibtex(full, typedCore().resolveCiteKey(full)) : null;
    });
    await copyText(text, `BibTeX copied for ${picked.length} papers`);
  }

  /** On a picked row, with more than one pick, the menu acts on all picks. */
  function bulkMenu(event: MouseEvent, id: string): boolean {
    if (picked.length < 2 || !selected.has(id)) return false;
    openContextMenu(
      event,
      bulkPaperMenuItems({
        count: picked.length,
        statuses: PAPER_STATUSES,
        statusLabel: (s) => statusLabel(s as PaperStatus),
        setStatus: (s) => void bulkStatus(s),
        copyBibtex: () => void bulkBibtex(),
        clear: () => setSelected(new Set()),
      }),
    );
    return true;
  }

  function toggleSort(key: SortKey) {
    if (sortKey === key) setStoredSort({ key, dir: sortDir === "asc" ? "desc" : "asc" });
    else setStoredSort({ key, dir: key === "year" ? "desc" : "asc" });
  }

  const rows = useMemo(() => {
    const list = [...papers];
    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sortKey === "title") {
        return a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) * dir;
      }
      if (sortKey === "authors") {
        const aa = a.authors[0] ?? "";
        const bb = b.authors[0] ?? "";
        return aa.localeCompare(bb, undefined, { sensitivity: "base" }) * dir;
      }
      if (sortKey === "year") {
        const ay = a.year ?? (sortDir === "asc" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
        const by = b.year ?? (sortDir === "asc" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
        return (ay - by) * dir;
      }
      const ai = PAPER_STATUSES.indexOf(a.status);
      const bi = PAPER_STATUSES.indexOf(b.status);
      return (ai - bi) * dir;
    });
    return list;
  }, [papers, sortKey, sortDir]);

  const sortHeader = (key: SortKey, label: string, className: string) => (
    <SortHeader
      label={label}
      className={className}
      active={sortKey === key}
      dir={sortDir}
      onSort={() => toggleSort(key)}
    />
  );

  return (
    <Table
      className="papers-table"
      scrollClassName="papers-table-scroll"
      empty="No papers to show."
      head={
        <>
          <th className="papers-col-pick">
            <span className="sr-only">Pick</span>
          </th>
          {sortHeader("title", "Title", "papers-col-title")}
          {sortHeader("authors", "Authors", "papers-col-authors")}
          {sortHeader("year", "Year", "papers-col-year")}
          {sortHeader("status", "Status", "papers-col-status")}
          <th className="papers-col-link">Link</th>
          <th className="papers-col-open">
            <span className="sr-only">Open</span>
          </th>
        </>
      }
    >
          {rows.map((paper) => (
            <PaperTableRow
              key={paper.id}
              paper={paper}
              readOnly={isReadOnly(paper.id)}
              sharedByName={sharedOwnerName(paper.id)}
              onOpen={() => onOpen(paper.id)}
              onReplace={onReplace}
              picked={selected.has(paper.id)}
              onPick={() => setSelected((prev) => toggleSelected(prev, paper.id))}
              onBulkMenu={(event) => bulkMenu(event, paper.id)}
            />
          ))}
    </Table>
  );
}

function PaperTableRow({
  paper,
  readOnly,
  sharedByName,
  onOpen,
  onReplace,
  picked,
  onPick,
  onBulkMenu,
}: {
  paper: PaperSummary | Paper;
  readOnly: boolean;
  sharedByName?: string;
  onOpen: () => void;
  onReplace: (p: Paper) => void;
  picked: boolean;
  onPick: () => void;
  onBulkMenu: (event: MouseEvent) => boolean;
}) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const link = paperExternalLink(paper);
  const authors =
    paper.authors.length === 0
      ? "—"
      : paper.authors.length === 1
        ? paper.authors[0]!
        : `${paper.authors[0]} et al.`;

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

  // Same actions as the card's menu, so a row and a card offer the same things.
  function showMenu(event: MouseEvent) {
    if (onBulkMenu(event)) return;
    openContextMenu(
      event,
      paperRowMenuItems({
        hasReader: rowHasRemoteReader(paper),
        openNote: onOpen,
        openReader: () => router.push(readyCore().buildLocusLink({ paperId: paper.id })),
        copyReference: () => void copyPaperAs("reference", paper, getContainer().papers),
        copyBibtex: () => void copyPaperAs("bibtex", paper, getContainer().papers),
      }),
    );
  }

  return (
    <tr onContextMenu={showMenu}>
      <td className="papers-col-pick">
        <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Pick ${paper.title}`} />
      </td>
      <td className="papers-col-title">
        <Button variant="link" onClick={onOpen} title={paper.title}>
          <span className="papers-table-title">{paper.title}</span>
        </Button>
        {readOnly && sharedByName && (
          <span className="muted papers-table-shared">Shared by {sharedByName}</span>
        )}
      </td>
      <td className="papers-col-authors" title={paper.authors.join(", ") || undefined}>
        {authors}
      </td>
      <td className="papers-col-year">{paper.year ?? "—"}</td>
      <td className="papers-col-status">
        <StatusSelect
          value={paper.status}
          statuses={PAPER_STATUSES}
          disabled={readOnly || busy}
          onChange={(st) => void changeStatus(st)}
          label={`Status for ${paper.title}`}
          title={readOnly ? "Read-only: only the paper's owner can change its status" : busy ? "Saving…" : undefined}
        />
      </td>
      <td className="papers-col-link">
        {link ? (
          <Button variant="link" href={link.href} target="_blank" rel="noreferrer" title={link.label}>
            <span className="papers-link-full">{link.label} ↗</span>
            <span className="papers-link-short" aria-hidden>↗</span>
          </Button>
        ) : (
          "—"
        )}
      </td>
      <td className="papers-col-open">
        <IconButton label={`Open note for ${paper.title}`} tip="Open note"
          onClick={onOpen}
        >
          <OpenIcon />
        </IconButton>
      </td>
    </tr>
  );
}
