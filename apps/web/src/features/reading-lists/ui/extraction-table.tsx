"use client";

import { readyCore } from "@/lib/rust-core";
import { paperHref } from "@/features/papers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import Link from "next/link";
import type { Paper, PaperFieldDef, PaperFieldValueData, ReadingListTreeNode } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { AI_PROPOSALS_CHANGED_EVENT, latestGate } from "@/lib/parts";
import { formatError } from "@/lib/format-error";
import { useTransientFlag } from "@/lib/hooks/use-copy-feedback";
import { Select } from "@/components/select";
import { MultiSelect } from "@/components/multi-select";
import { buildProposeFillPrompt, emptyCellPaperIds, flattenPaperRows, relationTitles, type ExtractionRow, type PendingFieldFill } from "../application/parts";
import { extractionLatex, matrixCsv, matrixMarkdown, type MatrixColumnId } from "../application/extraction-latex";
import { normalizeBibtexKeys, papersToRis } from "../application/list-ris-bib";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import { CardMenu } from "@/components/card-menu";
import { Table } from "@/components/table";

function isFillableField(def: PaperFieldDef): boolean {
  return def.kind === "text" || def.kind === "number" || def.kind === "select" || def.kind === "multi_select";
}

/** Structured comparison table over papers in a list (and nested sublists). */
export function ExtractionTable({
  node,
  papers,
  readOnly = false,
}: {
  node: ReadingListTreeNode;
  papers: Paper[];
  readOnly?: boolean;
}) {
  const [defs, setDefs] = useState<PaperFieldDef[]>([]);
  const [rows, setRows] = useState<ExtractionRow[]>([]);
  const [columns, setColumns] = useState<MatrixColumnId[]>(["title", "authors", "year", "venue", "status"]);
  const [pending, setPending] = useState<PendingFieldFill[]>([]);
  // Cells being saved, keyed by pendingKey(paperId, fieldId): only that cell waits (P2-176).
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const { activeKey: msg, trigger: flashMsg } = useTransientFlag(2000);
  const [promptFieldId, setPromptFieldId] = useState<string | null>(null);
  // Reloads overlap (mount, each save, each proposals event): keep the newest.
  const [beginReload] = useState(latestGate);
  const titleById = useMemo(() => new Map(papers.map((p) => [p.id, p.title])), [papers]);

  const reload = useCallback(async () => {
    const isCurrent = beginReload();
    const listIds = readyCore().collectListIds([node]);
    const [nextDefs, items, allValues, proposals] = await Promise.all([
      getContainer().paperFields.listPaperFieldDefs(),
      getContainer().readingLists.listItemsForLists(listIds),
      getContainer().paperFields.listPaperFieldValuesForProject(),
      getContainer().aiProposals.listPending(),
    ]);
    if (!isCurrent()) return;
    const paperIds = items.flatMap((item) => (item.paperId ? [item.paperId] : []));
    setDefs(nextDefs);
    setRows(flattenPaperRows(papers, paperIds, allValues, nextDefs));
    setPending(readyCore().pendingFieldFills(proposals));
    setColumns((prev) => {
      const fieldCols = nextDefs.map((d) => `field:${d.id}` as const);
      const kept = prev.filter(
        (c) =>
          c === "title" ||
          c === "authors" ||
          c === "venue" ||
          c === "year" ||
          c === "status" ||
          fieldCols.includes(c as `field:${string}`),
      );
      const missing = fieldCols.filter((c) => !kept.includes(c));
      return [...kept, ...missing];
    });
  }, [node, papers, beginReload]);

  useEffect(() => {
    void reload().catch((err) => setError(formatError(err)));
  }, [reload]);

  // A hidden table does not reload on the event; it notes the change and
  // reloads once it is shown again.
  const screenActive = useScreenActive();
  const missedChange = useRef(false);
  useEffect(() => {
    if (!screenActive || !missedChange.current) return;
    missedChange.current = false;
    void reload().catch((err) => setError(formatError(err)));
  }, [screenActive, reload]);
  useEffect(() => {
    const onChange = () => {
      if (!screenActive) {
        missedChange.current = true;
        return;
      }
      void reload().catch((err) => setError(formatError(err)));
    };
    window.addEventListener(AI_PROPOSALS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(AI_PROPOSALS_CHANGED_EVENT, onChange);
  }, [reload, screenActive]);

  const availableColumns = useMemo(() => {
    return [
      { value: "title", label: "Title" },
      { value: "authors", label: "Authors" },
      { value: "venue", label: "Venue" },
      { value: "year", label: "Year" },
      { value: "status", label: "Status" },
      ...defs.map((d) => ({ value: `field:${d.id}`, label: d.name })),
    ];
  }, [defs]);

  const pendingByCell = useMemo(() => {
    const map = new Map<string, PendingFieldFill>();
    const counts = new Map<string, number>();
    for (const fill of pending) {
      const key = readyCore().pendingKey(fill.paperId, fill.fieldId);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      map.set(key, fill); // last pending wins for preview
    }
    return { map, counts };
  }, [pending]);

  const listPendingCount = useMemo(() => {
    const paperIds = new Set(rows.map((r) => r.paper.id));
    return pending.filter((p) => paperIds.has(p.paperId)).length;
  }, [pending, rows]);

  async function saveCell(paperId: string, fieldId: string, value: PaperFieldValueData | null) {
    const key = readyCore().pendingKey(paperId, fieldId);
    setSaving((prev) => new Set(prev).add(key));
    setError(null);
    try {
      await getContainer().paperFields.setPaperFieldValue(paperId, fieldId, value);
      await reload();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSaving((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  async function copy(kind: "md" | "csv" | "latex") {
    const text =
      kind === "latex"
        ? extractionLatex(rows, defs, columns, node.list.name)
        : kind === "md"
          ? matrixMarkdown(rows, defs, columns)
          : matrixCsv(rows, defs, columns);
    try {
      await navigator.clipboard.writeText(text);
      flashMsg(
        kind === "latex"
          ? "Copied LaTeX table"
          : kind === "md"
            ? "Copied markdown table"
            : "Copied CSV",
      );
    } catch (err) {
      setError(`Clipboard unavailable: ${formatError(err)}`);
    }
  }

  function downloadCsv() {
    const csv = matrixCsv(rows, defs, columns);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = node.list.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "matrix";
    a.href = url;
    a.download = `${slug}-matrix.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    flashMsg("Downloaded CSV");
  }

  async function copyProposePrompt(fieldId: string) {
    const def = defs.find((d) => d.id === fieldId);
    if (!def || !isFillableField(def)) return;
    const pendingKeys = new Set(
      pending.filter((p) => p.fieldId === fieldId).map((p) => readyCore().pendingKey(p.paperId, p.fieldId)),
    );
    const pendingPaperIds = pending.filter((p) => p.fieldId === fieldId).map((p) => p.paperId);
    const emptyIds = new Set(emptyCellPaperIds(rows, fieldId, pendingPaperIds));
    const targets = rows
      .filter((r) => emptyIds.has(r.paper.id))
      .map((r) => ({ id: r.paper.id, title: r.paper.title }));
    const promptPapers = targets.length
      ? targets
      : rows
          .filter((r) => !pendingKeys.has(readyCore().pendingKey(r.paper.id, fieldId)))
          .map((r) => ({ id: r.paper.id, title: r.paper.title }));
    if (!promptPapers.length) {
      setError("Every paper in this column already has a pending fill — review or reject those first.");
      setPromptFieldId(null);
      return;
    }
    const prompt = buildProposeFillPrompt({
      listId: node.list.id,
      fieldId,
      fieldName: def.name,
      papers: promptPapers,
    });
    try {
      await navigator.clipboard.writeText(prompt);
      setPromptFieldId(null);
      flashMsg(
        targets.length
          ? `Copied fill prompt for ${targets.length} empty cell${targets.length === 1 ? "" : "s"}`
          : `Copied fill prompt for ${promptPapers.length} paper${promptPapers.length === 1 ? "" : "s"}`,
      );
    } catch (err) {
      setError(`Clipboard unavailable: ${formatError(err)}`);
    }
  }

  function downloadBibtex() {
    const listPapers = rows.map((r) => r.paper);
    const normalized = normalizeBibtexKeys(readyCore().libraryBibtex(listPapers));
    const blob = new Blob([normalized], { type: "application/x-bibtex;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "reading-list.bib";
    a.click();
    URL.revokeObjectURL(url);
    flashMsg(`Downloaded reading-list.bib (${listPapers.length})`);
  }

  function downloadRis() {
    const listPapers = rows.map((r) => r.paper);
    const ris = papersToRis(listPapers);
    const blob = new Blob([ris], { type: "application/x-research-info-systems;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "reading-list.ris";
    a.click();
    URL.revokeObjectURL(url);
    flashMsg(`Downloaded reading-list.ris (${listPapers.length})`);
  }

  return (
    <div className="extraction-table">
      <div className="extraction-table-toolbar">
        <MultiSelect
          id={`extract-cols-${node.list.id}`}
          values={columns}
          onChange={(next) =>
            setColumns(next.length ? (next as MatrixColumnId[]) : ["title"])
          }
          allLabel="Columns"
          ariaLabel="Table columns"
          options={availableColumns}
        />
        <CardMenu
          label="Export table"
          items={[
            {
              id: "copy-group",
              label: "Copy",
              onSelect: () => undefined,
              submenu: [
                { id: "copy-latex", label: "LaTeX (booktabs)", onSelect: () => void copy("latex") },
                { id: "copy-md", label: "Markdown", onSelect: () => void copy("md") },
                { id: "copy-csv", label: "CSV", onSelect: () => void copy("csv") },
              ],
            },
            {
              id: "download-group",
              label: "Download",
              onSelect: () => undefined,
              submenu: [
                { id: "dl-csv", label: "CSV (.csv)", onSelect: downloadCsv },
                { id: "dl-bib", label: "BibTeX (.bib)", onSelect: downloadBibtex },
                { id: "dl-ris", label: "RIS (.ris)", onSelect: downloadRis },
              ],
            },
          ]}
        />
        {msg && <span className="muted" role="status" aria-live="polite">{msg}</span>}
      </div>
      {listPendingCount > 0 && (
        <p className="extraction-pending-banner" role="status">
          {listPendingCount} proposed fill{listPendingCount === 1 ? "" : "s"} pending review.{" "}
          <Link href="/ai-review">Open AI review →</Link>
        </p>
      )}
      {error && <FormError>{error}</FormError>}
      <Table
        scrollClassName="extraction-table-scroll"
        empty="No papers in this list yet."
        head={columns.map((c) => {
                const fieldId = c.startsWith("field:") ? c.slice("field:".length) : null;
                const def = fieldId ? defs.find((d) => d.id === fieldId) : null;
                const fillable = def ? isFillableField(def) : false;
                return (
                  <th key={c}>
                    <div className="extraction-th">
                      <span>{availableColumns.find((o) => o.value === c)?.label ?? c}</span>
                      {!readOnly && fillable && fieldId && (
                        <Button variant="link" size="sm"
                          onClick={() => setPromptFieldId((cur) => (cur === fieldId ? null : fieldId))}
                        >
                          Propose fill
                        </Button>
                      )}
                    </div>
                    {promptFieldId === fieldId && fieldId && (
                      <div className="extraction-propose-panel">
                        <p className="muted">
                          Copies an agent prompt for your paired MCP session. Nothing is written until you approve each cell on AI review.
                        </p>
                        <Button
                          size="sm"
                          onClick={() => void copyProposePrompt(fieldId)}
                        >
                          Copy agent prompt
                        </Button>
                      </div>
                    )}
                  </th>
                );
              })}
      >
            {rows.map((row) => (
              <tr key={row.paper.id}>
                {columns.map((column) => {
                  const fieldId = column.startsWith("field:") ? column.slice("field:".length) : null;
                  const cellKey = fieldId ? readyCore().pendingKey(row.paper.id, fieldId) : null;
                  const fill = cellKey ? pendingByCell.map.get(cellKey) : undefined;
                  const dupCount = cellKey ? pendingByCell.counts.get(cellKey) ?? 0 : 0;
                  return (
                    <td key={column} className={fill ? "extraction-cell-pending" : undefined}>
                      {fill ? (
                        <div className="extraction-pending-cell" title={fill.preview}>
                          <span className="extraction-pending-label">
                            Pending review{dupCount > 1 ? ` · ${dupCount}` : ""}
                          </span>
                          <span className="extraction-pending-preview">{fill.preview || "—"}</span>
                        </div>
                      ) : (
                        <ExtractionCell
                          row={row}
                          column={column}
                          defs={defs}
                          titleById={titleById}
                          disabled={readOnly || (cellKey !== null && saving.has(cellKey))}
                          onSave={saveCell}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
      </Table>
    </div>
  );
}

function ExtractionCell({
  row,
  column,
  defs,
  titleById,
  disabled,
  onSave,
}: {
  row: ExtractionRow;
  column: MatrixColumnId;
  defs: PaperFieldDef[];
  titleById: ReadonlyMap<string, string>;
  disabled: boolean;
  onSave: (paperId: string, fieldId: string, value: PaperFieldValueData | null) => void;
}) {
  if (column === "title") {
    return (
      <Button variant="link" href={paperHref(row.paper.id)}>
        {row.paper.title}
      </Button>
    );
  }
  if (column === "authors") return <span>{row.paper.authors?.length ? row.paper.authors.join(", ") : "—"}</span>;
  if (column === "venue") return <span>{row.paper.venue || "—"}</span>;
  if (column === "year") return <span>{row.paper.year ?? "—"}</span>;
  if (column === "status") return <span>{readyCore().enumLabel("paperStatus", row.paper.status)}</span>;

  const fieldId = column.slice("field:".length);
  const def = defs.find((d) => d.id === fieldId);
  const value = row.values.get(fieldId);
  if (!def) return <span>—</span>;

  if (def.kind === "relation" || def.kind === "rollup") {
    return (
      <span>
        {value == null
          ? "—"
          : Array.isArray(value)
            ? relationTitles(value, titleById)
            : String(value)}
      </span>
    );
  }

  if (def.kind === "select") {
    return (
      <Select
        value={(value as string | undefined) ?? ""}
        disabled={disabled}
        onChange={(e) => onSave(row.paper.id, fieldId, e.target.value || null)}
        aria-label={def.name}
      >
        <option value="">—</option>
        {def.options.map((opt) => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
      </Select>
    );
  }

  if (def.kind === "multi_select") {
    const current = Array.isArray(value) ? value : [];
    return (
      <div className="paper-field-multi">
        {def.options.map((opt) => {
          const checked = current.includes(opt);
          return (
            <label key={opt} className="paper-field-check">
              <input className="wf-check"
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={() => {
                  const next = checked
                    ? current.filter((x) => x !== opt)
                    : [...current, opt];
                  onSave(row.paper.id, fieldId, next.length ? next : null);
                }}
              />
              {opt}
            </label>
          );
        })}
      </div>
    );
  }

  return (
    <ExtractionTextCell
      kind={def.kind === "number" ? "number" : "text"}
      value={value}
      disabled={disabled}
      label={def.name}
      onCommit={(next) => onSave(row.paper.id, fieldId, next)}
    />
  );
}

function ExtractionTextCell({
  kind,
  value,
  disabled,
  label,
  onCommit,
}: {
  kind: "text" | "number";
  value: PaperFieldValueData | undefined;
  disabled: boolean;
  label: string;
  onCommit: (next: PaperFieldValueData | null) => void;
}) {
  const initial =
    kind === "number"
      ? typeof value === "number"
        ? String(value)
        : ""
      : typeof value === "string"
        ? value
        : "";
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);

  return (
    <input
      className="paper-field-input"
      type={kind === "number" ? "number" : "text"}
      aria-label={label}
      value={draft}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (kind === "number") {
          if (draft.trim() === "") {
            onCommit(null);
            return;
          }
          const n = Number(draft);
          if (Number.isFinite(n)) onCommit(n);
          else setDraft(initial);
          return;
        }
        const trimmed = draft.trim();
        const current = typeof value === "string" ? value : "";
        if (trimmed !== current) onCommit(trimmed || null);
      }}
    />
  );
}
