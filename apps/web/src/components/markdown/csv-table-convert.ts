import { escapeLatexCell } from "@/lib/export-utils";

function splitRow(line: string, delimiter: string): string[] {
  if (delimiter === "\t") return line.split("\t").map((c) => c.trim());
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/** Parses pasted CSV or TSV text into a 2D array of string cells. */
export function parseDelimitedTable(raw: string): string[][] {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const delimiter = lines[0]!.includes("\t") ? "\t" : ",";
  return lines.map((l) => splitRow(l, delimiter));
}

/**
 * Returns true only when `raw` is unambiguously tabular CSV or TSV (2..200 lines,
 * every row has the same column count >= 2, and it isn't already a Markdown table).
 */
export function looksLikeTabularPaste(raw: string): boolean {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2 || lines.length > 200) return false;
  if (lines[0]!.startsWith("|")) return false;
  const delim = lines[0]!.includes("\t") ? "\t" : ",";
  const rows = lines.map((l) => splitRow(l, delim));
  const cols = rows[0]!.length;
  if (cols < 2) return false;
  return rows.every((r) => r.length === cols);
}

/** Matches a numeric cell (optional sign, currency, thousands separators, decimals, sci notation, percent). */
const NUMERIC_CELL =
  /^(?:[-+]?[$£€]?\d{1,3}(?:[ ,]\d{3})*(?:\.\d+)?%?|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?%?)$/;

function isNumericColumn(bodyRows: string[][], col: number): boolean {
  const sample = bodyRows.map((r) => (r[col] ?? "").trim()).filter(Boolean);
  return sample.length > 0 && sample.every((v) => NUMERIC_CELL.test(v));
}

function escapeMdCell(cell: string): string {
  const escaped = cell.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
  return escaped.length === 0 ? " " : escaped;
}

/** Converts pasted CSV/TSV into a GitHub-Flavored Markdown table (right-aligning numeric columns). */
export function delimitedToMarkdownTable(raw: string): string {
  const rows = parseDelimitedTable(raw);
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => escapeMdCell(r[i] ?? ""));
  const bodyRows = rows.slice(1);
  const header = pad(rows[0]!);
  const sep = Array.from({ length: colCount }, (_, c) => (isNumericColumn(bodyRows, c) ? "---:" : "---"));
  const body = bodyRows.map((r) => `| ${pad(r).join(" | ")} |`);
  return [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...body].join("\n");
}

/** Converts pasted CSV/TSV into a publication-ready LaTeX `booktabs` table. */
export function delimitedToLatexTable(raw: string, caption?: string): string {
  const rows = parseDelimitedTable(raw);
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => escapeLatexCell(r[i] ?? ""));
  const bodyRows = rows.slice(1);
  const colSpec = Array.from({ length: colCount }, (_, c) => (isNumericColumn(bodyRows, c) ? "r" : "l")).join("");
  const header = `${pad(rows[0]!).join(" & ")} \\\\`;
  const body = bodyRows.map((r) => `${pad(r).join(" & ")} \\\\`);
  const cap = caption?.trim() ? `\n\\caption{${escapeLatexCell(caption.trim())}}` : "";
  return [
    "\\begin{table}[t]",
    "\\centering",
    `\\begin{tabular}{${colSpec}}`,
    "\\toprule",
    header,
    "\\midrule",
    ...body,
    "\\bottomrule",
    "\\end{tabular}" + cap,
    "\\end{table}",
  ].join("\n");
}
