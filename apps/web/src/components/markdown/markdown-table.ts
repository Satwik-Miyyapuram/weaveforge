// Pipe-table structure for markdown.tsx: which lines are rows, their cells and alignment.

/** Split one table row into cells, honouring `\|` as a literal pipe. */
export function splitRow(line: string): string[] {
  // Only an unescaped trailing pipe closes the row; `\|` at the end is a cell's text.
  const trimmed = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** A pipe that separates cells, not one written `\|`. */
function hasCellPipe(line: string): boolean {
  return /(?<!\\)\|/.test(line);
}

const DIVIDER_CELL = /^:?-+:?$/;

/** The `|---|:--:|` line that turns the row above it into a header. With or without leading pipes. */
function isTableDivider(line: string | undefined): boolean {
  if (line === undefined || !hasCellPipe(line)) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => DIVIDER_CELL.test(cell));
}

/** A header row over a divider with the same number of cells is a table. */
export function isTableStart(lines: readonly string[], index: number): boolean {
  const header = lines[index];
  if (header === undefined || !hasCellPipe(header) || !isTableDivider(lines[index + 1])) return false;
  return splitRow(header).length === splitRow(lines[index + 1]!).length;
}

/** A line that ends a table: blank, or the start of another block. */
export function endsTable(trimmed: string): boolean {
  return trimmed === "" || /^(#{1,6}\s|```|>|\$\$|[-*]\s|\d+[.)]\s)/.test(trimmed);
}

/** Alignment as a class, not an inline style — the page's CSP has no `unsafe-inline`. */
export function alignClass(cell: string): string {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return ' class="md-center"';
  if (right) return ' class="md-right"';
  return "";
}

/**
 * The cells of each body row. A line that is not a row of its own (no leading
 * pipe in a pipe-led table, no separator in a bare one) is the rest of the cell
 * above it, wrapped onto a new line.
 */
export function tableCells(lines: readonly string[], leadingPipe: boolean): string[][] {
  const rows: string[][] = [];
  for (const line of lines) {
    const isRow = leadingPipe ? line.trim().startsWith("|") : hasCellPipe(line);
    if (isRow || rows.length === 0) {
      rows.push(splitRow(line));
      continue;
    }
    const row = rows[rows.length - 1]!;
    const rest = line.trim().replace(/(?<!\\)\|$/, "").trim();
    row[row.length - 1] = `${row[row.length - 1] ?? ""} ${rest}`.trim();
  }
  return rows;
}
