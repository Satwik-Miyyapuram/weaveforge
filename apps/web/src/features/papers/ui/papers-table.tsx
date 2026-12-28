"use client";

import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { PAPER_STATUSES, type Paper, type PaperStatus, type PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { OpenIcon } from "@/components/view-icons";
import { paperExternalLink } from "./paper-external-link";
import { StatusSelect } from "@/components/status-select";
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
import { readyCore } from "@/lib/rust-core";
import { useRouter } from "next/navigation";
import { DEFAULT_TABLE_SORT, sanitizeTableSort, type TableSort, type TableSortKey } from "./table-sort";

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
  externalSort,
  isReadOnly,
  sharedOwnerName,
  onOpen,
  onReplace,
}: {
  papers: readonly (PaperSummary | Paper)[];
  /** Sort selected in FilterRow; overrides column sort until a header is clicked. */
  externalSort?: string;
  isReadOnly: (id: string) => boolean;
  sharedOwnerName: (id: string) => string | undefined;
  onOpen: (id: string) => void;
  onReplace: (p: Paper) => void;
}) {
  type SortKey = TableSortKey;
  // Remembered per project, and read back through the sanitizer so a bad value falls back to the default.
  const projectId = useProject().current?.id;
  const [storedSort, setStoredSort] = usePersistedState<TableSort>(
    projectScopedKey("thesis.papers.tableSort", projectId),
    DEFAULT_TABLE_SORT,
  );
  const { key: sortKey, dir: sortDir } = sanitizeTableSort(storedSort);
  const [useExternalOrder, setUseExternalOrder] = useState(Boolean(externalSort));
  const prevExternal = useRef(externalSort);

  useEffect(() => {
    if (externalSort === prevExternal.current) return;
    prevExternal.current = externalSort;
    if (!externalSort) return;
    if (externalSort === "title") {
      setStoredSort({ key: "title", dir: "asc" });
      setUseExternalOrder(false);
    } else if (externalSort === "year" || externalSort === "year_desc") {
      setStoredSort({ key: "year", dir: "desc" });
      setUseExternalOrder(false);
    } else if (externalSort === "year_asc") {
      setStoredSort({ key: "year", dir: "asc" });
      setUseExternalOrder(false);
    } else if (externalSort === "status") {
      setStoredSort({ key: "status", dir: "asc" });
      setUseExternalOrder(false);
    } else {
      setUseExternalOrder(true);
    }
  }, [externalSort, setStoredSort]);

  function toggleSort(key: SortKey) {
    setUseExternalOrder(false);
    if (sortKey === key) setStoredSort({ key, dir: sortDir === "asc" ? "desc" : "asc" });
    else setStoredSort({ key, dir: key === "year" ? "desc" : "asc" });
  }

  const rows = useMemo(() => {
    if (useExternalOrder) return [...papers];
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
  }, [papers, sortKey, sortDir, useExternalOrder]);

  const sortHeader = (key: SortKey, label: string, className: string) => (
    <SortHeader
      label={label}
      className={className}
      active={!useExternalOrder && sortKey === key}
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
              onOpen={onOpen}
              onReplace={onReplace}
            />
          ))}
    </Table>
  );
}

/** Memoised: a tab switch re-renders the table, but unchanged rows keep their DOM work. */
const PaperTableRow = memo(function PaperTableRow({
  paper,
  readOnly,
  sharedByName,
  onOpen,
  onReplace,
}: {
  paper: PaperSummary | Paper;
  readOnly: boolean;
  sharedByName?: string;
  onOpen: (id: string) => void;
  onReplace: (p: Paper) => void;
}) {
  const [busy, setBusy] = useState(false);
  const open = () => onOpen(paper.id);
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
    openContextMenu(
      event,
      paperRowMenuItems({
        hasReader: rowHasRemoteReader(paper),
        openNote: open,
        openReader: () => router.push(readyCore().buildLocusLink({ paperId: paper.id })),
        copyReference: () => void copyPaperAs("reference", paper, getContainer().papers),
        copyBibtex: () => void copyPaperAs("bibtex", paper, getContainer().papers),
      }),
    );
  }

  return (
    <tr onContextMenu={showMenu}>
      <td className="papers-col-title">
        <Button variant="link" onClick={open} title={paper.title}>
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
          onClick={open}
        >
          <OpenIcon />
        </IconButton>
      </td>
    </tr>
  );
});
