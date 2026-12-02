/**
 * The SQL-text helpers of the test PostgREST emulator (`pglite-client.ts`).
 * They lived in wf-core until 0.9.9; only this test harness used them, so they
 * moved here and no longer ship in the app's wasm.
 */

/** A Postgres array literal, each element double-quoted with `"` and `\` escaped. */
export function pgArray(values: readonly unknown[]): string {
  return `{${values.map((v) => `"${String(v).replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
}

/** A column name, trimmed and double-quoted. Only `[A-Za-z_][A-Za-z0-9_]*` passes, because it is spliced into SQL. */
export function ident(name: string): string {
  const trimmed = name.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    throw new Error(`Not a column name the local database will accept: ${name}`);
  }
  return `"${trimmed}"`;
}

/** The right side of `is`, which is spliced into SQL, so only these three pass. */
export function isLiteral(text: string): string {
  if (text === "null" || text === "true" || text === "false") return text;
  throw new Error(`\`is\` takes null, true or false, not: ${text}`);
}

/** A `select` column list: empty or `*` is every column; otherwise each name goes through `ident`. */
export function projection(columns: string): string {
  const trimmed = columns.trim();
  if (trimmed === "" || trimmed === "*") return "*";
  return trimmed
    .split(",")
    .map((column) => (column.trim() === "*" ? "*" : ident(column)))
    .join(", ");
}

/**
 * Splits top-level comma-separated expressions, ignoring commas inside parentheses
 * and inside double-quoted values (where a backslash escapes the next character).
 * Empty pieces are dropped and the rest trimmed.
 */
export function splitTopLevel(expression: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let quoted = false;
  let escaped = false;
  const flush = () => {
    const piece = current.trim();
    if (piece) parts.push(piece);
    current = "";
  };
  for (const ch of expression) {
    if (quoted) {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) flush();
    else current += ch;
  }
  flush();
  return parts;
}

const FILTER_OPERATORS: Record<string, string> = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  like: "like",
  ilike: "ilike",
};

/** The SQL operator a PostgREST filter name maps to, or undefined when there is none. */
export function filterOperator(name: string): string | undefined {
  return Object.hasOwn(FILTER_OPERATORS, name) ? FILTER_OPERATORS[name] : undefined;
}

/** The pieces of an `in` list written as text, e.g. `(a,b)` or `a,b`. */
export function inItems(text: string): string[] {
  const open = text.startsWith("(") ? text.slice(1) : text;
  const inner = open.endsWith(")") ? open.slice(0, -1) : open;
  return inner
    .split(",")
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "");
}

/** The value of one `or()` clause: a double-quoted value is unquoted, and each backslash escapes the next character. */
export function orValue(joined: string): string {
  if (joined.length < 2 || !joined.startsWith('"') || !joined.endsWith('"')) return joined;
  return joined.slice(1, -1).replace(/\\(.)/gs, "$1");
}

/** One `order()` term: the quoted column, its direction (ascending unless `false`), and where nulls sort when given. */
export function orderClause(column: string, ascending?: boolean, nullsFirst?: boolean): string {
  const direction = ascending === false ? "desc" : "asc";
  const nulls = nullsFirst == null ? "" : nullsFirst ? " nulls first" : " nulls last";
  return `${ident(column)} ${direction}${nulls}`;
}

/** `range(from, to)` as `[limit, offset]`; inclusive at both ends, neither below zero. */
export function rangeWindow(from: number, to: number): [number, number] {
  return [Math.max(0, to - from + 1), Math.max(0, from)];
}

/** The tail of a statement: ` order by …`, ` limit n`, then ` offset n` when the offset is non-zero. */
export function tailClause(orderBy: string | undefined, limit: number | undefined, offset: number): string {
  const order = orderBy == null ? "" : ` order by ${orderBy}`;
  const lim = limit == null ? "" : ` limit ${limit}`;
  return `${order}${lim}${offset ? ` offset ${offset}` : ""}`;
}
