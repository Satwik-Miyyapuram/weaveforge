"use client";

import { memo, useMemo, useState } from "react";
import { PAPER_STATUSES, type Paper, type PaperStatus, type PaperSummary } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { OpenIcon } from "@/components/view-icons";
import { paperExternalLink } from "./paper-external-link";
import { StatusSelect } from "@/components/status-select";
import { SortHeader } from "@/components/sort-header";
import { Table } from "@/components/table";
import { Button, IconButton } from "@/components/button";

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
  type SortKey = "title" | "authors" | "year" | "status";
  const [sortKey, setSortKey] = useState<SortKey>("title");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "year" ? "desc" : "asc");
    }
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
  const link = paperExternalLink(paper);
  const authors =
    paper.authors.length === 0
      ? "—"
      : paper.authors.length === 1
        ? paper.authors[0]!
        : `${paper.authors[0]} et al.`;

  async function changeStatus(status: PaperStatus) {
    setBusy(true);
    try {
      onReplace(await getContainer().papers.updatePaper.setStatus(paper.id, status));
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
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
