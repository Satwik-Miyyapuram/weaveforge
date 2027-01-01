import type { PaperFieldDef, PaperFieldValueData } from "@weaveforge/core";
import type { ExtractionColumnId, ExtractionRow } from "./parts";

export type MatrixColumnId = ExtractionColumnId | "authors" | "venue";

/** Escapes special LaTeX characters for safe inclusion inside a tabular cell. */
export function escapeLatexCell(raw: string): string {
  return raw
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([&%$#_{}])/g, "\\$1")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/\r?\n/g, " ");
}

/** Formats one matrix cell as plain text for Markdown, CSV, and LaTeX export. */
export function formatMatrixCell(
  row: ExtractionRow,
  col: MatrixColumnId,
  defs: readonly PaperFieldDef[],
): string {
  if (col === "title") return row.paper.title;
  if (col === "authors") return (row.paper.authors ?? []).join(", ");
  if (col === "venue") return row.paper.venue ?? "";
  if (col === "year") return row.paper.year != null ? String(row.paper.year) : "";
  if (col === "status") return row.paper.status;
  const fieldId = col.slice("field:".length);
  const value: PaperFieldValueData | undefined = row.values.get(fieldId);
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(String).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const def = defs.find((d) => d.id === fieldId);
  void def;
  return String(value);
}

export function matrixColumnLabel(col: MatrixColumnId, defs: readonly PaperFieldDef[]): string {
  if (col === "title") return "Title";
  if (col === "authors") return "Authors";
  if (col === "venue") return "Venue";
  if (col === "year") return "Year";
  if (col === "status") return "Status";
  const fieldId = col.slice("field:".length);
  return defs.find((d) => d.id === fieldId)?.name ?? fieldId;
}

/** Renders the comparison matrix as a publication-ready LaTeX `booktabs` table. */
export function extractionLatex(
  rows: readonly ExtractionRow[],
  defs: readonly PaperFieldDef[],
  columns: readonly MatrixColumnId[],
  caption?: string,
): string {
  const align = columns.map((c) => (c === "year" ? "r" : "l")).join("");
  const headers = columns.map((c) => escapeLatexCell(matrixColumnLabel(c, defs))).join(" & ");
  const body = rows.map((row) =>
    columns.map((c) => escapeLatexCell(formatMatrixCell(row, c, defs) || "--")).join(" & ") + " \\\\",
  );
  const slug = (caption || "comparison")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "comparison";

  return [
    "\\begin{table}[t]",
    "\\centering",
    `\\begin{tabular}{${align}}`,
    "\\toprule",
    `${headers} \\\\`,
    "\\midrule",
    ...body,
    "\\bottomrule",
    "\\end{tabular}",
    caption ? `\\caption{${escapeLatexCell(caption)}}` : "\\caption{Paper comparison matrix}",
    `\\label{tab:${slug}}`,
    "\\end{table}",
  ].join("\n");
}

/** Renders a Markdown table supporting Authors and Venue alongside core/custom columns. */
export function matrixMarkdown(
  rows: readonly ExtractionRow[],
  defs: readonly PaperFieldDef[],
  columns: readonly MatrixColumnId[],
): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const head = `| ${columns.map((c) => esc(matrixColumnLabel(c, defs))).join(" | ")} |`;
  const sep = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map(
    (row) => `| ${columns.map((c) => esc(formatMatrixCell(row, c, defs))).join(" | ")} |`,
  );
  return [head, sep, ...body].join("\n");
}

/** Renders RFC-4180 CSV supporting Authors and Venue alongside core/custom columns. */
export function matrixCsv(
  rows: readonly ExtractionRow[],
  defs: readonly PaperFieldDef[],
  columns: readonly MatrixColumnId[],
): string {
  const esc = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const head = columns.map((c) => esc(matrixColumnLabel(c, defs))).join(",");
  const body = rows.map((row) =>
    columns.map((c) => esc(formatMatrixCell(row, c, defs))).join(","),
  );
  return [head, ...body].join("\n");
}
