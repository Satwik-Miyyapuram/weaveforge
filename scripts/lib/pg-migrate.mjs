/**
 * Copying a Postgres database into another one, table by table.
 *
 * The order tables are loaded in is derived from the target's own foreign keys
 * rather than written down here. A hardcoded list is correct exactly until
 * someone adds a table, and then it is wrong in a way that surfaces as a
 * constraint violation halfway through a migration.
 *
 * Every write is `on conflict do nothing` against the primary key, which makes
 * the whole run resumable: interrupted at any point, running it again finishes
 * the job instead of failing on what already landed.
 */

/** Rows per insert. Large enough to amortize round trips, small enough to not blow the parameter limit. */
const BATCH_ROWS = 500;

/** Postgres refuses a statement with more than this many bound parameters. */
const MAX_PARAMS = 60_000;

/**
 * Load order: parents before children.
 *
 * Depth is the longest chain of foreign keys from a table with no parents.
 * Self-references are excluded — a tree of notes points at itself and would
 * otherwise never reach a finite depth — and are handled by deferring
 * constraints during the load instead. Tables in a longer cycle have no
 * finite depth either; they come last rather than not at all.
 */
export async function tableLoadOrder(client, schema = "public") {
  const { rows } = await client.query(
    `
    with recursive tables as (
      select c.oid as tbl, c.relname::text as name
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind = 'r'
    ),
    edges as (
      select con.conrelid as child, con.confrelid as parent
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_class p on p.oid = con.confrelid
      join pg_namespace pn on pn.oid = p.relnamespace
      where con.contype = 'f' and n.nspname = $1 and pn.nspname = $1
        and con.conrelid <> con.confrelid
    ),
    lvl as (
      select t.tbl, t.name, 0 as depth
      from tables t
      where not exists (select 1 from edges e where e.child = t.tbl)
      union all
      select t.tbl, t.name, l.depth + 1
      from tables t
      join edges e on e.child = t.tbl
      join lvl l on l.tbl = e.parent
      where l.depth < 32
    )
    -- Tables in a foreign-key cycle never reach depth 0; they are kept, last.
    select t.name, coalesce(max(l.depth), 33) as depth
    from tables t left join lvl l on l.tbl = t.tbl
    group by t.name order by 2, 1
    `,
    [schema],
  );
  return rows.map((row) => row.name);
}

/**
 * Silence user triggers for a load, inside the caller's open transaction.
 * Returns whether that worked.
 *
 * Replica mode needs superuser on some managed servers. A refused SET aborts
 * the whole transaction, so it runs under a savepoint and the fallback
 * (deferring constraints) can still run after a refusal.
 */
export async function silenceTriggers(client) {
  await client.query("savepoint silence_triggers");
  try {
    await client.query("set local session_replication_role = replica");
    await client.query("release savepoint silence_triggers");
    return true;
  } catch {
    await client.query("rollback to savepoint silence_triggers");
    await client.query("set constraints all deferred");
    return false;
  }
}

/**
 * Columns worth copying.
 *
 * Generated columns are excluded because Postgres refuses to be told their
 * value — `vault_pages.body_preview` is derived from the body, and an insert
 * that names it fails outright. Identity columns declared ALWAYS are the same:
 * the sequence owns them, and they are re-derived on the target.
 */
async function columnsOf(client, table, schema = "public") {
  const { rows } = await client.query(
    `select column_name from information_schema.columns
     where table_schema = $1 and table_name = $2
       and is_generated <> 'ALWAYS'
       and coalesce(identity_generation, '') <> 'ALWAYS'
     order by ordinal_position`,
    [schema, table],
  );
  return rows.map((row) => row.column_name);
}

/** Primary key columns, for the conflict target that makes a re-run a no-op. */
async function primaryKeyOf(client, table, schema = "public") {
  const { rows } = await client.query(
    `select a.attname
     from pg_index i
     join pg_class c on c.oid = i.indrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
     where i.indisprimary and n.nspname = $1 and c.relname = $2`,
    [schema, table],
  );
  return rows.map((row) => row.attname);
}

/**
 * Copy one table.
 *
 * Only the columns both sides have are copied. A source column the target lacks
 * is dropped rather than being an error: the two schemas are the same migration
 * history, but a source that is a version ahead should still be migratable, and
 * losing a column the target cannot store is better than refusing to run.
 *
 * A conflicting row is updated, not skipped. This matters more than it looks:
 * applying the schema fires `on_auth_user_created`, which writes a `profiles`
 * row with default values the moment a user is inserted. Skipping conflicts
 * would leave every migrated user with the default role and `org_setup_complete`
 * false — the migration would report success and quietly reset who everyone is.
 * The source is the authority here, so the source wins.
 */
export async function copyTable(source, target, table, options = {}) {
  const schema = options.schema ?? "public";
  const sourceColumns = await columnsOf(source, table, schema);
  const targetColumns = await columnsOf(target, table, schema);
  if (sourceColumns.length === 0 || targetColumns.length === 0) {
    return { table, copied: 0, skipped: "missing on one side" };
  }

  const shared = sourceColumns.filter((column) => targetColumns.includes(column));
  const dropped = sourceColumns.filter((column) => !targetColumns.includes(column));
  if (shared.length === 0) return { table, copied: 0, skipped: "no shared columns" };

  const pk = await primaryKeyOf(target, table, schema);
  // Without a key, `on conflict` never fires, so copying onto rows already there
  // would duplicate every one of them.
  if (!pk.length) {
    const { rows } = await target.query(`select exists (select 1 from "${schema}"."${table}") as present`);
    if (rows[0]?.present) {
      throw new Error(`"${table}" has no primary key and already has rows; empty it before copying again`);
    }
  }
  const quoted = shared.map((column) => `"${column}"`).join(", ");
  const rowsPerBatch = Math.max(1, Math.min(BATCH_ROWS, Math.floor(MAX_PARAMS / shared.length)));

  // Mirror the source onto the target. Idempotent either way, but `do update`
  // is what makes a row a trigger already created carry the real values.
  const updatable = shared.filter((column) => !pk.includes(column));
  const conflict = !pk.length
    ? "on conflict do nothing"
    : updatable.length === 0
      ? `on conflict (${pk.map((column) => `"${column}"`).join(", ")}) do nothing`
      : `on conflict (${pk.map((column) => `"${column}"`).join(", ")}) do update set ` +
        updatable.map((column) => `"${column}" = excluded."${column}"`).join(", ");

  // Read through a cursor, one batch at a time: a whole-table select holds the
  // largest table in memory at once (41-08). A cursor needs a transaction.
  let copied = 0;
  let read = 0;
  await source.query("begin");
  try {
    await source.query(`declare wf_copy no scroll cursor for select ${quoted} from "${schema}"."${table}"`);
    for (;;) {
      const { rows: batch } = await source.query(`fetch ${rowsPerBatch} from wf_copy`);
      if (batch.length === 0) break;
      read += batch.length;
      const values = [];
      const tuples = batch.map((row, rowIndex) => {
        const placeholders = shared.map((column, columnIndex) => {
          values.push(row[column]);
          return `$${rowIndex * shared.length + columnIndex + 1}`;
        });
        return `(${placeholders.join(", ")})`;
      });
      const result = await target.query(
        `insert into "${schema}"."${table}" (${quoted}) values ${tuples.join(", ")} ${conflict}`,
        values,
      );
      copied += result.rowCount ?? 0;
      if (batch.length < rowsPerBatch) break;
    }
    await source.query("close wf_copy");
    await source.query("commit");
  } catch (error) {
    await source.query("rollback").catch(() => {});
    throw error;
  }

  return { table, copied, read, dropped };
}

/**
 * Bring sequences in line with the data just loaded.
 *
 * Without this, a table whose id comes from a sequence hands out values that
 * already exist — the first insert after a migration fails on the primary key,
 * which is a confusing way to discover the migration was incomplete.
 */
export async function resyncSequences(client, schema = "public") {
  const { rows } = await client.query(
    `select
       quote_ident(n.nspname) || '.' || quote_ident(c.relname) as seq,
       quote_ident(tn.nspname) || '.' || quote_ident(t.relname) as tbl,
       quote_ident(a.attname) as col
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     join pg_depend d on d.objid = c.oid and d.classid = 'pg_class'::regclass
     join pg_class t on t.oid = d.refobjid
     join pg_namespace tn on tn.oid = t.relnamespace
     join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
     where c.relkind = 'S' and n.nspname = $1`,
    [schema],
  );

  for (const row of rows) {
    await client.query(
      `select setval($1::regclass, coalesce((select max(${row.col}) from ${row.tbl}), 0) + 1, false)`,
      [row.seq],
    );
  }
  return rows.length;
}

/**
 * Whether any table in `schema` holds a row.
 *
 * Probes the tables themselves. `pg_stat_user_tables.n_live_tup` is a statistic:
 * it reads 0 until analyze or autovacuum runs, so right after a restore a full
 * database looked empty.
 */
export async function hasAnyRows(client, schema = "public") {
  const { rows: tables } = await client.query(
    "select tablename from pg_tables where schemaname = $1 order by tablename",
    [schema],
  );
  for (const { tablename } of tables) {
    const { rows } = await client.query(`select exists (select 1 from "${schema}"."${tablename}") as present`);
    if (rows[0]?.present) return true;
  }
  return false;
}

/** Row counts per table, for comparing the two sides afterwards. */
export async function rowCounts(client, tables, schema = "public") {
  const counts = {};
  for (const table of tables) {
    const { rows } = await client.query(`select count(*)::int as n from "${schema}"."${table}"`);
    counts[table] = rows[0].n;
  }
  return counts;
}

/**
 * SQL for one md5 over a table's rows, ordered by primary key.
 *
 * Each value goes through `quote_nullable`, so NULL is the word NULL and text
 * is quoted: `(NULL, 'v')` and `('v', NULL)` differ, and a comma inside a
 * value cannot pass for the separator. `concat_ws` alone skipped NULLs.
 */
export function rowFingerprintSql(table, columns, primaryKey) {
  const list = columns.map((c) => `quote_nullable("${c}"::text)`).join(", ");
  const order = primaryKey.map((c) => `"${c}"`).join(", ");
  return `select md5(string_agg(concat_ws(',', ${list}), E'\n' order by ${order})) as h
     from "public"."${table}"`;
}

/** The last line of a verify run. Never "safe" when user isolation went untested. */
export function cutoverVerdict(failureCount, isolationProbed) {
  if (failureCount > 0) return { ok: false, message: `✖ ${failureCount} check(s) failed. Do not cut over.` };
  if (!isolationProbed) {
    return {
      ok: false,
      message: "· The target matches the source, but user isolation was not probed. Not proven safe to cut over.",
    };
  }
  return { ok: true, message: "✓ The target matches the source and isolates users. Safe to cut over." };
}
