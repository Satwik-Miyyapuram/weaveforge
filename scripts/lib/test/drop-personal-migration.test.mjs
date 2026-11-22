// Static checks on the personal-table archive migration (0165), its rollback,
// and the held follow-ups (0166 hard drop, 0167 ported tables).
// Nothing here touches a database: the SQL is only read and parsed.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root =
  process.env.DROP_MIG_ROOT ??
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const forwardPath = join(root, "db/held/0165_drop_personal_tables.sql");
const rollbackPath = join(root, "db/migrations-rollback/0165_drop_personal_tables.sql");
const held0166Path = join(root, "db/held/0166_drop_legacy_archive.sql");
const held0167Path = join(root, "db/held/0167_archive_ported_tables.sql");

const KEPT_LIVE = [
  "user_settings",
  "overleaf_connections",
  "overleaf_linked_reports",
  "overleaf_workshop_sessions",
  "project_keys",
  "milestones",
  "projects",
];

/** Tables 0165 archives (the 21 personal tables). */
const ARCHIVED = [
  "reader_annotations", "annotation_pins", "annotation_quotation_types",
  "paper_locus_anchors", "paper_field_values", "paper_field_defs", "paper_tags",
  "paper_relations", "reading_list_items", "screening_decisions", "citation_alert_tracks",
  "library_pins", "ai_audit_records", "ai_proposals", "project_integrations",
  "vault_pages", "log_entries", "report_sections", "tags", "reading_lists", "papers",
];

/**
 * Baseline for the relay/web ratchet: files under apps/relay and apps/web/src that
 * still reach an archived table by name (from('x'), rest/v1/x, "x"). RELAY-PORT
 * (feat/098-relay-port) and the web route ports lower this number. It must never
 * grow. Measured 2026-11-22 on fix/B08 base acc30860c plus this branch.
 */
const ARCHIVED_HIT_BASELINE = 7;

/** SQL with `--` line comments removed, so prose in headers cannot trip a check. */
function code(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/** Table names listed in the `foreach t in array array[ ... ]` move block. */
function moveList(sql) {
  const match = sql.match(/foreach t in array array\[([\s\S]*?)\]/);
  assert.ok(match, "no `foreach t in array array[...]` move block found");
  return [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

/** All files under dir with the given extensions, skipping build output. */
function walk(dir, exts, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "target" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

test("0165 is a real DO block guard and runs before anything else", () => {
  const sql = code(forwardPath).trimStart();
  assert.match(sql, /^do\s+\$\$/i, "first statement must be a DO block");
  const guard = sql.slice(0, sql.indexOf("$$;", sql.indexOf("$$") + 2));
  assert.match(guard, /exported_097_at/);
  assert.match(guard, /raise exception '0165 refused/);
  assert.match(guard, /if\s+total\s*>\s*0\s+then/i);
});

test("0165 guard refuses when profiles.exported_097_at is missing (0164 not applied)", () => {
  const sql = code(forwardPath);
  assert.match(sql, /column_name = 'exported_097_at'/);
  assert.match(sql, /Apply 0164 first\./);
});

test("0165 guard checks that mark_exported_097() exists (0164 function)", () => {
  const sql = code(forwardPath);
  assert.match(sql, /to_regprocedure\('(public\.)?mark_exported_097\(\)'\)/);
  assert.match(sql, /mark_exported_097\(\) is missing/);
});

test("0165 never uses CASCADE", () => {
  assert.doesNotMatch(code(forwardPath), /cascade/i);
});

test("0165 never drops a table", () => {
  assert.doesNotMatch(code(forwardPath), /drop\s+table/i);
});

test("0165 moves none of the kept-live tables into the archive", () => {
  const moved = moveList(code(forwardPath));
  for (const name of KEPT_LIVE) {
    assert.ok(!moved.includes(name), `${name} must stay live in 0165`);
  }
});

test("0165 archives exactly the 21 personal tables", () => {
  assert.deepEqual([...moveList(code(forwardPath))].sort(), [...ARCHIVED].sort());
});

test("0165 copies personal comments and crdt_updates with LIKE INCLUDING ALL", () => {
  const sql = code(forwardPath);
  assert.match(sql, /legacy_archive\.comments_personal\s*\(?\s*like public\.comments including all/i);
  assert.match(sql, /legacy_archive\.crdt_updates_personal\s*\(?\s*like public\.crdt_updates including all/i);
});

test("0165 drops the two live FKs into the archive-bound tables, by name", () => {
  const sql = code(forwardPath);
  assert.match(sql, /experiments_related_paper_fkey/);
  assert.match(sql, /overleaf_linked_reports_project_id_fkey/);
  assert.match(sql, /drop constraint/i);
});

test("0165 delete_user_account_data loops over archive tables with user/owner/author columns", () => {
  const sql = code(forwardPath);
  const fn = sql.slice(sql.indexOf("delete_user_account_data"));
  assert.match(fn, /legacy_archive/);
  assert.match(fn, /'user_id', 'owner_id', 'author_id'/);
  assert.match(fn, /grant execute on function public\.delete_user_account_data\(uuid\) to service_role/i);
});

test("every table 0165 moves into legacy_archive is moved back by the rollback", () => {
  const forward = moveList(code(forwardPath));
  assert.ok(forward.length > 0);
  const rollback = code(rollbackPath);
  const missing = forward.filter((name) => !moveList(rollback).includes(name));
  assert.deepEqual(missing, []);
});

test("rollback grants archived tables to authenticated only, never anon", () => {
  const rollback = code(rollbackPath);
  assert.doesNotMatch(rollback, /grant\s[^;]*\bto\s+anon\b/i);
  assert.match(rollback, /to authenticated/);
});

test("0165 drops the sync triggers on each archived table before moving it", () => {
  const sql = code(forwardPath);
  for (const fn of ["sync_stamp", "sync_tombstone", "sync_untombstone"]) {
    assert.match(sql, new RegExp(`'${fn}'`), `${fn} must be matched by the trigger drop`);
  }
  const dropAt = sql.indexOf("pg_trigger");
  const moveAt = sql.indexOf("set schema legacy_archive");
  assert.ok(dropAt > 0 && moveAt > 0, "0165 must drop triggers and move tables");
  assert.ok(dropAt < moveAt, "trigger drop must precede the SET SCHEMA move");
  assert.match(sql, /drop trigger %I on public\.%I/);
});

test("rollback re-creates the sync triggers on every restored table that had them", () => {
  const rollback = code(rollbackPath);
  assert.match(rollback, /from sync_tables/);
  for (const fn of ["sync_stamp", "sync_tombstone", "sync_untombstone"]) {
    assert.match(rollback, new RegExp(`execute function ${fn}\\(\\)`));
  }
});

test("rollback 2b copies each sync trigger definition verbatim from the migration that first created it", () => {
  const rollback = readFileSync(rollbackPath, "utf8");
  const start = rollback.indexOf("2b. Re-create the sync triggers");
  const end = rollback.indexOf("-- 3. Foreign keys");
  assert.ok(start > 0 && end > start, "rollback 2b block not found");
  const block = rollback.slice(start, end);
  // 0158 replaced 0134's untombstone timing, so its literal is the one that counts.
  const origins = [
    ["0118_sync_change_feed.sql", "sync_stamp"],
    ["0134_sync_tombstones.sql", "sync_tombstone"],
    ["0158_sync_untombstone_guard.sql", "sync_untombstone"],
  ];
  for (const [file, fn] of origins) {
    const src = readFileSync(join(root, "db/migrations", file), "utf8");
    const line = src
      .split("\n")
      .find((l) => l.includes("create trigger") && l.includes(`execute function ${fn}()`));
    assert.ok(line, `${file} must create the ${fn} trigger`);
    assert.ok(block.includes(line.trim()), `rollback 2b must copy ${file}'s ${fn} definition verbatim`);
  }
});

test("0166 drops archive FKs before the table drops (held, static order)", () => {
  const sql = code(held0166Path);
  const fk = sql.indexOf("drop constraint");
  const table = sql.indexOf("drop table");
  assert.ok(fk > 0 && table > 0, "0166 must contain both steps");
  assert.ok(fk < table, "FK drops must precede table drops");
});

test("0166 hard drop lives only under db/held, never in db/migrations", () => {
  const inMigrations = readdirSync(join(root, "db/migrations")).filter((n) =>
    n.startsWith("0166_"),
  );
  assert.deepEqual(inMigrations, []);
  assert.ok(existsSync(held0166Path));
});

test("0167 is held: under db/held, never in db/migrations", () => {
  const inMigrations = readdirSync(join(root, "db/migrations")).filter((n) =>
    n.startsWith("0167_"),
  );
  assert.deepEqual(inMigrations, []);
  assert.ok(existsSync(held0167Path));
});

test("0167 moves exactly the ported tables and keeps the same DO-block guard", () => {
  const sql = code(held0167Path);
  assert.match(sql, /exported_097_at/);
  assert.match(sql, /raise exception '0167 refused/);
  const moved = moveList(sql);
  assert.deepEqual(
    [...moved].sort(),
    ["milestones", "overleaf_connections", "overleaf_linked_reports",
     "overleaf_workshop_sessions", "projects", "project_keys", "user_settings"].sort(),
  );
});

test("0167 account deletion deletes ported rows in legacy_archive by owner column, children first", () => {
  const sql = code(held0167Path);
  const at = sql.indexOf("create or replace function public.delete_user_account_data");
  assert.ok(at > 0, "0167 must re-create delete_user_account_data");
  const fn = sql.slice(at);
  const names = (text) => [...text.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  const list = names(fn.match(/foreach t in array array\[([\s\S]*?)\]/)[1]);
  const order = [
    "overleaf_linked_reports", "overleaf_workshop_sessions", "overleaf_connections",
    "milestones", "project_keys", "projects", "user_settings",
  ];
  const idx = order.map((t) => list.indexOf(t));
  order.forEach((t, i) => assert.ok(idx[i] >= 0, `${t} must be deleted in the legacy_archive loop`));
  for (let i = 1; i < idx.length; i++) {
    assert.ok(idx[i - 1] < idx[i], `${order[i - 1]} must be deleted before ${order[i]}`);
  }
  assert.doesNotMatch(fn, /delete from public\.(milestones|projects|user_settings|project_keys|overleaf_)/,
    "no ported table is deleted in public");
  assert.match(fn,
    /delete from legacy_archive\.project_keys x using legacy_archive\.projects p where x\.project_id = p\.id and p\.user_id = \$1/,
    "project_keys has no owner column, so it is deleted through its project");
  assert.match(fn, /grant execute on function public\.delete_user_account_data\(uuid\) to service_role/i);
});

test("every ported table has an account delete rule in 0167", () => {
  const raw = readFileSync(held0167Path, "utf8");
  const names = (text) => [...text.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  const moveSection = raw.slice(raw.indexOf("-- 3. Move the ported tables"), raw.indexOf("-- 4. No live"));
  const moved = names(moveSection.match(/foreach t in array array\[([\s\S]*?)\]/)[1]);
  const sql = code(held0167Path);
  // The sync tables move in their own block (step 1b), so read that list too.
  const syncMoved = names(sql.match(/foreach t in array array\[('sync_tables'[\s\S]*?)\]/)[1]);
  // sync_tables holds only config rows (no user data), so it has no account delete rule by design.
  const exempt = new Set(["sync_tables"]);
  const fn = sql.slice(sql.indexOf("create or replace function public.delete_user_account_data"));
  const deleted = names(fn.match(/foreach t in array array\[([\s\S]*?)\]/)[1]);
  assert.ok(moved.length > 0, "0167 move list not found");
  assert.ok(syncMoved.includes("sync_tombstones"), "sync_tombstones must move in 0167");
  for (const t of [...moved, ...syncMoved.filter((t) => !exempt.has(t))]) {
    assert.ok(deleted.includes(t), `${t} moves to legacy_archive but has no delete rule in account deletion`);
  }
});

test("0165 header says reading_list_items and paper_tags are guarded only through their parent row", () => {
  const raw = readFileSync(forwardPath, "utf8");
  const header = raw.slice(0, raw.indexOf("create schema if not exists legacy_archive"));
  assert.match(header, /reading_list_items and paper_tags have no timestamp columns/,
    "the header must say these two tables have no timestamp to compare");
  assert.match(header, /guarded only through (its|their) parent row/,
    "the header must say a child-only edit is guarded through the parent row");
});

test("0167 drops every sync trigger before the sync functions move, and checks none is left", () => {
  const sql = code(held0167Path);
  const syncMove = sql.indexOf("'sync_tables', 'sync_tombstones'");
  const trig = sql.slice(sql.indexOf("pg_trigger"), syncMove);
  assert.ok(sql.indexOf("pg_trigger") > 0 && syncMove > 0, "0167 must drop triggers, then move sync tables");
  assert.doesNotMatch(trig, /relname in \(/, "trigger drop must not be limited to a fixed table list");
  for (const fn of ["sync_stamp", "sync_tombstone", "sync_untombstone", "sync_tombstones_purge_user"]) {
    assert.match(trig, new RegExp(`'${fn}'`), `${fn} must be matched by the trigger drop`);
  }
  assert.match(sql, /raise exception '0167 refused: % trigger\(s\) outside legacy_archive still call/);
  // Any table in any schema: no schema filter and no exclusion list, so experiments is covered.
  assert.doesNotMatch(trig, /nspname\s*=\s*'public'/, "trigger drop must not be limited to public");
  assert.doesNotMatch(trig, /\bnot in\b/i, "trigger drop must not exclude any table by name");
  // The post-move check counts every trigger, on any table, whose function lives in legacy_archive.
  assert.match(
    sql,
    /join pg_proc p on p\.oid = t\.tgfoid\s+join pg_namespace pn on pn\.oid = p\.pronamespace\s+where not t\.tgisinternal\s+and pn\.nspname = 'legacy_archive'/,
    "step 4 must count triggers on any table that call a legacy_archive function",
  );
});

test("0167 drops the live FKs into projects before projects moves", () => {
  const sql = code(held0167Path);
  for (const con of [
    "experiments_project_id_fkey",
    "lab_snapshots_project_id_fkey",
    "crdt_updates_project_id_fkey",
  ]) {
    assert.match(sql, new RegExp(con));
  }
});

test("relay and web reach archived tables only up to the recorded baseline", () => {
  const roots = [join(root, "apps/relay"), join(root, "apps/web/src")].filter(existsSync);
  assert.ok(roots.length === 2, "apps/relay and apps/web/src must exist");
  // Only unambiguous access forms: client .from('x') and PostgREST rest/v1/x.
  // A bare quoted word is too broad (UI labels, enum values), so it is not matched.
  const patterns = ARCHIVED.map((t) => [
    new RegExp(`from\\(['"\`]${t}['"\`]\\)`),
    new RegExp(`rest/v1/${t}\\b`),
  ]).flat();
  const files = roots.flatMap((r) => walk(r, [".ts", ".tsx", ".rs", ".mjs"]));
  const hits = files.filter((f) => {
    const text = readFileSync(f, "utf8");
    return patterns.some((p) => p.test(text));
  });
  const shown = hits.map((h) => relative(root, h).replaceAll("\\", "/")).sort();
  assert.ok(
    shown.length <= ARCHIVED_HIT_BASELINE,
    `archived-table hits grew to ${shown.length} (baseline ${ARCHIVED_HIT_BASELINE}):\n${shown.join("\n")}`,
  );
});

test("0165 guard covers owner-less archived tables through their parent row", () => {
  const guard = code(forwardPath).slice(0, code(forwardPath).indexOf("create schema if not exists legacy_archive"));
  assert.match(guard, /x\.paper_id/, "paper_tags must join to papers");
  assert.match(guard, /join public\.papers p on p\.id = x\.paper_id/);
  assert.match(guard, /join public\.reading_lists p on p\.id = x\.list_id/, "reading_list_items must join to reading_lists");
  assert.match(guard, /join public\.projects p on p\.id = x\.project_id/, "project_integrations must join to projects");
  assert.match(guard, /x\.reviewer_id as uid/, "screening_decisions owner is reviewer_id");
});

test("0165 guard compares project_integrations child updated_at, not only the parent project", () => {
  const guard = code(forwardPath).slice(0, code(forwardPath).indexOf("create schema if not exists legacy_archive"));
  const branch = guard.slice(
    guard.indexOf("'project_integrations' then"),
    guard.indexOf("'screening_decisions' then", guard.indexOf("'project_integrations' then")),
  );
  assert.match(branch, /x\.updated_at/, "a row edited after the export must count as changed");
});

test("0165 guard never skips an archived table that lacks an owner column", () => {
  const guard = code(forwardPath).slice(0, code(forwardPath).indexOf("create schema if not exists legacy_archive"));
  assert.doesNotMatch(guard, /if col is null then\s+continue/, "owner-less tables must not be skipped");
  assert.match(guard, /has no owner column and no parent join/);
});

test("0165 guard raises on an archived table that is missing and not on the known-absent list", () => {
  const guard = code(forwardPath).slice(0, code(forwardPath).indexOf("create schema if not exists legacy_archive"));
  assert.match(guard, /known_absent/);
  assert.match(guard, /is missing and is not on the known-absent list/);
  assert.doesNotMatch(guard, /if to_regclass\('public\.' \|\| t\) is null then\s+continue/);
});

test("0165 leaves milestone comments live; 0167 moves them", () => {
  const sql = code(forwardPath);
  const from = sql.indexOf("comments_personal");
  const to = sql.indexOf("crdt_updates_personal");
  assert.ok(from > 0 && to > from, "0165 comment step must be present");
  assert.doesNotMatch(sql.slice(from, to), /'milestone'/, "0165 must not archive milestone comments");
  const guardText = sql.slice(0, sql.indexOf("create schema if not exists legacy_archive"));
  assert.doesNotMatch(guardText, /'milestone'/, "0165 guard must not count milestone comments");
  const held = code(held0167Path);
  assert.match(held, /legacy_archive\.comments_personal/, "0167 must move comments into the archive");
  assert.match(held, /'milestone'/, "0167 must move milestone comments");
  const heldGuard = held.slice(0, held.indexOf("-- 1. Drop the live foreign keys"));
  assert.match(heldGuard, /from public\.comments[\s\S]*'milestone'[\s\S]*author_id/, "0167 guard must count milestone comment authors");
});

test("0167 removes milestone comments from public before the milestones table moves", () => {
  const held = code(held0167Path);
  const del = held.indexOf("delete from public.comments where resource_type = 'milestone'");
  assert.ok(del > 0, "0167 must delete milestone comments from the live table");
  const move = held.indexOf("alter table if exists public.%I set schema legacy_archive", del);
  assert.ok(move > del, "milestones must move after the milestone comment delete");
});

test("0165 comment guard also refuses comments written after the export", () => {
  const guardText = code(forwardPath).slice(0, code(forwardPath).indexOf("create schema if not exists legacy_archive"));
  const commentStep = guardText.slice(guardText.indexOf("from public.comments"));
  assert.match(
    commentStep,
    /greatest\(c\.created_at, coalesce\(c\.resolved_at, c\.created_at\)\) > p\.exported_097_at/,
    "comment guard needs the changed-after check on the latest comment change (created or resolved)"
  );
  assert.match(commentStep, /p\.exported_097_at is null\s+or greatest\(/);
  assert.doesNotMatch(commentStep, /updated_at/, "public.comments has no updated_at column");
});

/** [child, parent] FK pairs among `names`, read from every CREATE TABLE in db/migrations. */
function fkEdges(names) {
  const dir = join(root, "db/migrations");
  const all = readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .map((n) => code(join(dir, n)))
    .join("\n");
  const edges = [];
  for (const child of names) {
    const block = all.match(new RegExp(`create table if not exists ${child} \\(([\\s\\S]*?)\\n\\);`));
    if (!block) continue;
    for (const r of block[1].matchAll(/references\s+(\w+)/g)) {
      if (names.includes(r[1])) edges.push([child, r[1]]);
    }
  }
  return edges;
}

test("0165 account deletion deletes archived tables children first, in FK order", () => {
  const sql = code(forwardPath);
  const fn = sql.slice(sql.indexOf("function public.delete_user_account_data"));
  const m = fn.match(/foreach t in array array\[([\s\S]*?)\]/);
  assert.ok(m, "delete function must loop over an ordered table list");
  const order = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  assert.deepEqual([...order].sort(), [...ARCHIVED].sort(), "order must list every archived table once");
  const edges = fkEdges(ARCHIVED);
  assert.ok(edges.length >= 10, "FK edges must be read from the migrations");
  for (const [child, parent] of edges) {
    if (child === parent) continue;
    assert.ok(order.indexOf(child) < order.indexOf(parent), `${child} must be deleted before ${parent}`);
  }
});

test("0165 account deletion reaches owner-less archived rows through their parent, before live parents go", () => {
  const sql = code(forwardPath);
  const fn = sql.slice(sql.indexOf("function public.delete_user_account_data"));
  assert.match(fn, /delete from legacy_archive\.paper_tags x using legacy_archive\.papers p/);
  assert.match(fn, /delete from legacy_archive\.reading_list_items x using legacy_archive\.reading_lists p/);
  assert.match(fn, /delete from legacy_archive\.project_integrations x using public\.projects p/);
  assert.ok(
    fn.indexOf("legacy_archive.project_integrations") < fn.indexOf("delete from projects"),
    "archive deletes must run before the live projects delete",
  );
});

test("0165 account deletion clears copied comments and CRDT rows before the archived-table loop", () => {
  const sql = code(forwardPath);
  const fn = sql.slice(sql.indexOf("function public.delete_user_account_data"));
  const loop = fn.indexOf("foreach t in array");
  assert.ok(loop > 0, "archived-table loop must be present");
  const crdt = fn.indexOf("delete from legacy_archive.crdt_updates_personal");
  assert.ok(crdt > 0 && crdt < loop, "CRDT rows point at vault_pages, report_sections and log_entries, so they go first");
  const comments = fn.indexOf("delete from legacy_archive.comments_personal");
  assert.ok(comments > 0 && comments < loop, "copied comments go before the archived-table loop");
});

test("every archive table array in 0165 lists the same 21 tables (guard and move)", () => {
  const sql = code(forwardPath);
  const arrays = [...sql.matchAll(/foreach t in array array\[([\s\S]*?)\]/g)];
  assert.ok(arrays.length >= 2, "guard and move must both list the tables");
  for (const m of arrays) {
    const names = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    assert.deepEqual([...names].sort(), [...ARCHIVED].sort());
  }
});

test("rollback 0165 re-creates sync triggers on the same 21 tables the forward drop covers", () => {
  const rollback = readFileSync(rollbackPath, "utf8");
  const block = rollback.slice(rollback.indexOf("2b. Re-create the sync triggers"));
  const list = block.match(/s\.table_name in \(([\s\S]*?)\)/);
  assert.ok(list, "rollback must filter sync_tables by the archived list");
  const names = [...list[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  assert.deepEqual([...names].sort(), [...ARCHIVED].sort());
  for (const fn of ["sync_stamp", "sync_tombstone", "sync_untombstone"]) {
    assert.match(block, new RegExp(`execute function ${fn}\\(\\)`));
  }
});

test("0167 account deletion keeps children-first order and reaches owner-less archived rows", () => {
  const sql = code(held0167Path);
  const fn = sql.slice(sql.indexOf("function public.delete_user_account_data"));
  assert.match(fn, /delete from legacy_archive\.paper_tags x using legacy_archive\.papers p/);
  assert.match(fn, /delete from legacy_archive\.reading_list_items x using legacy_archive\.reading_lists p/);
  assert.match(fn, /delete from legacy_archive\.project_integrations x using legacy_archive\.projects p/);
  const m = fn.match(/foreach t in array array\[([\s\S]*?)\]/);
  assert.ok(m, "0167 delete must loop children-first over the archived tables");
  const order = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  for (const t of ARCHIVED) assert.ok(order.includes(t), `${t} missing from the 0167 delete order`);
  for (const [child, parent] of fkEdges(ARCHIVED)) {
    if (child === parent) continue;
    assert.ok(order.indexOf(child) < order.indexOf(parent), `${child} must be deleted before ${parent}`);
  }
});

test("0167 guard list equals the ported move list as sets", () => {
  const raw = readFileSync(held0167Path, "utf8");
  const names = (text) => [...text.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  // Pick the guard (step 0) and move (step 3) lists by their section anchors, not match order.
  const listIn = (section, label) => {
    const m = section.match(/foreach t in array array\[([\s\S]*?)\]/);
    assert.ok(m, `${label} list not found`);
    return names(m[1]);
  };
  // Anchors are comments, so slice the raw text (code() strips comments).
  const anchor = (text) => {
    const i = raw.indexOf(text);
    assert.ok(i >= 0, `0167 anchor not found: "${text}"`);
    return i;
  };
  const section = (from, to) => {
    const a = anchor(from);
    const b = anchor(to);
    assert.ok(a < b, `anchors out of order in 0167: "${from}" must come before "${to}"`);
    return raw.slice(a, b);
  };
  const guard = listIn(section("-- 0. Guard", "-- 1. Drop"), "0167 guard");
  const moved = listIn(section("-- 3. Move the ported tables", "-- 4. No live"), "0167 move");
  assert.deepEqual([...guard].sort(), [...moved].sort(),
    "0167 guard list must equal the ported move list as sets, so a missing table fails");
});

test("rollback 0165 header says to roll back 0167 first", () => {
  const header = readFileSync(rollbackPath, "utf8").split("\n").slice(0, 12).join("\n");
  assert.match(header, /0167/);
  assert.match(header, /roll back 0167 first/i);
});

test("rollback 0165 guards each step 3 foreign key add with a pg_constraint check (rerun-safe)", () => {
  const sql = readFileSync(rollbackPath, "utf8");
  for (const name of ["experiments_related_paper_fkey", "overleaf_linked_reports_project_id_fkey"]) {
    assert.match(
      sql,
      new RegExp(`if not exists \\(select 1 from pg_constraint where conname = '${name}' and conrelid = '[a-z_]+'::regclass\\) then[\\s\\S]*?add constraint ${name}[\\s\\S]*?end if;`),
      `${name} add must be inside a pg_constraint existence guard`,
    );
  }
});
test("rollback 0165 step 1 is rerun-safe: archive copies are restored only while they exist", () => {
  const sql = readFileSync(rollbackPath, "utf8");
  assert.match(sql, /to_regclass\('legacy_archive\.comments_personal'\) is not null/);
  assert.match(sql, /to_regclass\('legacy_archive\.crdt_updates_personal'\) is not null/);
});
test("0165 lists the functions to recheck and ships a read-only Dev pg_proc check", () => {
  const sql = readFileSync(forwardPath, "utf8");
  assert.match(
    sql,
    /Functions to recheck[\s\S]*?resource_owner[\s\S]*?compact_crdt_log[\s\S]*?delete_user_account_data[\s\S]*?can_edit_resource/,
  );
  const check = readFileSync(join(root, "scripts/check-archived-function-refs.sql"), "utf8");
  assert.match(check, /pg_proc/);
  assert.match(check, /prosrc/);
  assert.match(check, /legacy_archive|archived/i);
  for (const name of ARCHIVED) assert.match(check, new RegExp(`\\b${name}\\b`));
  assert.doesNotMatch(check, /\b(insert|update|delete|drop|alter|create)\s/i, "check script must be read-only");
});

test("rollback 0165 documents the captured grants and the validate-constraint follow-up", () => {
  const sql = readFileSync(rollbackPath, "utf8");
  assert.doesNotMatch(sql, /TODO/, "the grants TODO is closed");
  assert.match(sql, /Grants \(captured from dev/, "grants must name the dev capture");
  assert.match(sql, /-- Follow-up[^\n]*validate/i);
  assert.match(sql, /-- alter table experiments validate constraint experiments_related_paper_fkey;/);
  assert.match(sql, /-- alter table overleaf_linked_reports validate constraint overleaf_linked_reports_project_id_fkey;/);
});

test("every insert into a LIKE INCLUDING ALL archive table overrides the identity column", () => {
  // LIKE ... INCLUDING ALL copies an identity `id` as GENERATED ALWAYS, so an insert
  // that carries the original id fails unless it says OVERRIDING SYSTEM VALUE. Only
  // identity columns need it (crdt_updates.id). comments.id is a plain uuid, so the
  // comments_personal inserts here say it for consistency, not because they must.
  const files = [forwardPath, held0167Path];
  const sql = files.map((p) => code(p)).join("\n");
  const likeTables = [...sql.matchAll(/create table if not exists legacy_archive\.(\w+)\s*\(like [\w.]+ including all\)/gi)]
    .map((m) => m[1]);
  assert.ok(likeTables.length >= 2, "expected the LIKE INCLUDING ALL archive tables");
  const inserts = [...sql.matchAll(/insert into legacy_archive\.(\w+)\s+([\s\S]*?)\bselect\b/gi)];
  const checked = [];
  for (const [, table, between] of inserts) {
    if (!likeTables.includes(table)) continue;
    checked.push(table);
    assert.match(between, /^\s*overriding system value\s*$/i,
      `insert into legacy_archive.${table} must use OVERRIDING SYSTEM VALUE before select`);
  }
  assert.ok(checked.length >= 3, `expected 3 inserts into LIKE-copied tables, found ${checked.length}`);
});

test("0167 account deletion skips ported tables that do not exist on this database", () => {
  // The 0167 move skips a missing table, so the delete loop must skip it too.
  // Dev has no project_keys; without this guard every account deletion fails.
  const sql = code(held0167Path);
  const fn = sql.slice(sql.indexOf("create or replace function public.delete_user_account_data"));
  const loop = fn.slice(fn.indexOf("foreach t in array"));
  assert.match(loop, /to_regclass\('legacy_archive\.'\s*\|\|\s*t\) is null\s+then\s+continue;/,
    "the 0167 delete loop must skip a table missing from legacy_archive");
});

const rollback0167Path = join(root, "db/migrations-rollback/0167_archive_ported_tables.sql");

test("every whole-row insert in db/migrations-rollback overrides the identity column", () => {
  // A whole-row copy (no column list) carries the original id, so an identity column
  // (crdt_updates.id) rejects it unless the insert says OVERRIDING SYSTEM VALUE.
  // Inserts with an explicit column list do not copy id and are not checked.
  const dir = join(root, "db/migrations-rollback");
  let checked = 0;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql"))) {
    const sql = code(join(dir, name));
    for (const [, table, between] of sql.matchAll(/insert into\s+(?:legacy_archive\.)?(\w+)\s+([\s\S]*?)\bselect\b/gi)) {
      if (/^\s*\(/.test(between)) continue;
      checked += 1;
      assert.match(between, /^\s*overriding system value\s*$/i,
        `${name}: insert into ${table} must use OVERRIDING SYSTEM VALUE before select`);
    }
  }
  assert.ok(checked >= 2, `expected rollback inserts, found ${checked}`);
});

test("rollback 0167 is written and moves the ported tables back to public for authenticated only", () => {
  assert.ok(existsSync(rollback0167Path), "db/migrations-rollback/0167_archive_ported_tables.sql must exist");
  const sql = code(rollback0167Path);
  assert.deepEqual(moveList(sql), [
    "user_settings", "overleaf_connections", "overleaf_linked_reports",
    "overleaf_workshop_sessions", "milestones", "projects", "project_keys",
  ]);
  assert.match(sql, /alter table if exists legacy_archive\.%I set schema public/);
  assert.match(sql, /grant select, insert, update, delete on public\.%I to authenticated/);
  assert.doesNotMatch(sql, /^\s*grant\b[^;]*\banon\b/im, "rollback 0167 must never grant anon");
});

test("rollback 0167 re-adds the three project foreign keys NOT VALID, as the forward drops them", () => {
  const sql = code(rollback0167Path);
  for (const [tbl, con] of [
    ["experiments", "experiments_project_id_fkey"],
    ["lab_snapshots", "lab_snapshots_project_id_fkey"],
    ["crdt_updates", "crdt_updates_project_id_fkey"],
  ]) {
    assert.match(sql,
      new RegExp(`alter table ${tbl}\\s+add constraint ${con}\\s+foreign key \\(project_id\\) references projects\\(id\\) on delete cascade not valid`),
      `${con} must be re-added NOT VALID`);
  }
});

// legacy_rows_pending_097(): the 0.9.8 web gate's row probe (wiring is a TODO).
const pending097Path = join(root, "db/held/0168_legacy_rows_pending_097.sql");
const rollbackPending097Path = join(root, "db/migrations-rollback/0168_legacy_rows_pending_097.sql");

test("legacy_rows_pending_097 is held next to 0165, under db/held, never in db/migrations", () => {
  assert.ok(existsSync(pending097Path), "db/held/0168_legacy_rows_pending_097.sql exists");
  assert.ok(!existsSync(join(root, "db/migrations/0168_legacy_rows_pending_097.sql")));
});

test("legacy_rows_pending_097 is SECURITY DEFINER with an empty search_path and returns boolean", () => {
  const sql = code(pending097Path);
  assert.match(sql, /create or replace function public\.legacy_rows_pending_097\(\)\s+returns boolean/i);
  assert.match(sql, /language plpgsql\s+security definer/i);
  assert.match(sql, /set search_path = ''/);
});

test("legacy_rows_pending_097 reads only the caller's rows: uid from auth.uid(), null uid is false", () => {
  const sql = code(pending097Path);
  assert.match(sql, /uid uuid := auth\.uid\(\);/);
  assert.match(sql, /if uid is null then\s+return false;/);
  assert.match(sql, /execute stmt into hit using uid;/);
});

test("legacy_rows_pending_097 is false once profiles.exported_097_at is set, and NULL without 0164", () => {
  const sql = code(pending097Path);
  assert.match(sql, /exported_097_at is null/);
  assert.match(sql, /column_name = 'exported_097_at'\s*\n?\s*\)\s*then\s+return null;/, "missing 0164 column returns NULL (fail closed)");
});

test("legacy_rows_pending_097 returns NULL, never a silent skip, for a table, parent or owner column missing from both schemas", () => {
  const sql = code(pending097Path);
  assert.doesNotMatch(sql, /\bcontinue\b/, "a skipped table undercounts rows and would read as allow");
  assert.match(sql, /to_regclass\(format\('%I\.%I', sch, t\)\) is null then\s+return null;/);
  assert.match(sql, /to_regclass\(format\('%I\.%I', psch, pt\)\) is null then\s+return null;/);
  assert.match(sql, /if col is null then\s+return null;/);
});

test("legacy_rows_pending_097 never raises: no raise statement in the body", () => {
  assert.doesNotMatch(code(pending097Path), /\braise\b/i);
});

test("legacy_rows_pending_097 resolves each table to public while live and legacy_archive once moved", () => {
  const sql = code(pending097Path);
  assert.match(sql, /to_regclass\(format\('public\.%I', t\)\) is not null then 'public' else 'legacy_archive'/);
  assert.match(sql, /format\('%I\.%I'/, "relation names are built with format('%I')");
});

test("legacy_rows_pending_097 checks exactly the 21 archived personal tables", () => {
  const sql = code(pending097Path);
  assert.deepEqual([...moveList(sql)].sort(), [...ARCHIVED].sort());
});

test("legacy_rows_pending_097 reaches owner-less tables through their parent, as the 0165 delete does", () => {
  const sql = code(pending097Path);
  assert.match(sql, /t = 'screening_decisions' then[\s\S]*x\.reviewer_id = \$1/);
  assert.match(sql, /'reading_list_items' then 'reading_lists'/);
  assert.match(sql, /'paper_tags' then 'papers'/);
  assert.match(sql, /else 'projects' end/);
  assert.match(sql, /join %I\.%I p on p\.id = x\.%I where p\.user_id = \$1/);
});

test("legacy_rows_pending_097 is executable by authenticated only: revoked from public and anon", () => {
  const sql = code(pending097Path);
  assert.match(sql, /revoke all on function public\.legacy_rows_pending_097\(\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.legacy_rows_pending_097\(\) to authenticated;/);
  assert.doesNotMatch(sql, /grant execute[^;]*\sto\s+(anon|public)\b/);
});

test("legacy_rows_pending_097 has no transaction control and reloads PostgREST", () => {
  const sql = code(pending097Path);
  assert.doesNotMatch(sql, /\b(begin|commit|rollback)\s*;/i, "the caller owns the transaction");
  assert.match(sql, /notify pgrst, 'reload schema';/);
});

test("legacy_rows_pending_097 leaves a TODO to wire the web gate in install-097-web-port, with no web code", () => {
  const raw = readFileSync(pending097Path, "utf8");
  assert.match(raw, /TODO[^\n]*install-097-web-port/);
});

test("0165 forward header says the web gate uses legacy_rows_pending_097 before 0165 is applied", () => {
  const raw = readFileSync(forwardPath, "utf8");
  assert.match(raw, /--[^\n]*web old-user gate[^\n]*legacy_rows_pending_097[\s\S]*?BEFORE this/);
});

test("rollback 0167 header says the sync grants are wider than the migrations and to check \\dp", () => {
  const raw = readFileSync(rollback0167Path, "utf8");
  assert.match(raw, /-- Sync grants:[\s\S]*?0118:44 and 0134:32[\s\S]*?\\dp/);
});

test("rollback 0165 step 3 matches each foreign key by conname AND conrelid", () => {
  const sql = code(rollbackPath);
  assert.match(sql, /conname = 'experiments_related_paper_fkey' and conrelid = 'experiments'::regclass/);
  assert.match(sql, /conname = 'overleaf_linked_reports_project_id_fkey' and conrelid = 'overleaf_linked_reports'::regclass/);
});

test("rollback 0168 drops only legacy_rows_pending_097", () => {
  const sql = code(rollbackPending097Path);
  assert.match(sql, /drop function if exists public\.legacy_rows_pending_097\(\);/);
  assert.doesNotMatch(sql, /\b(drop table|cascade|truncate)\b/i);
  assert.doesNotMatch(sql, /\b(begin|commit|rollback)\s*;/i);
});

test("rollback 0167 guards each project foreign key add with a pg_constraint check (rerun-safe)", () => {
  const sql = code(rollback0167Path);
  for (const con of [
    "experiments_project_id_fkey",
    "lab_snapshots_project_id_fkey",
    "crdt_updates_project_id_fkey",
  ]) {
    assert.match(sql,
      new RegExp(`if not exists \\(select 1 from pg_constraint where conname = '${con}'\\) then`),
      `${con} add must be guarded by a pg_constraint check`);
  }
});

test("rollback 0167 re-grants sync_tables and sync_tombstones (authenticated CRUD, service_role all) after the move", () => {
  const sql = code(rollback0167Path);
  assert.match(sql,
    /array\['sync_tables', 'sync_tombstones'\][\s\S]*?grant select, insert, update, delete on public\.%I to authenticated[\s\S]*?grant all on public\.%I to service_role/,
    "the forward 0167 revoke on legacy_archive strips these grants; the rollback must restore them");
});

test("rollback 0167 restores the 0165 delete_user_account_data body so account deletion covers milestones, overleaf and projects", () => {
  const sql = code(rollback0167Path);
  assert.match(sql, /create or replace function public\.delete_user_account_data\(p_user_id uuid\)/);
  assert.match(sql, /delete from milestones where user_id = p_user_id;/);
  assert.match(sql, /delete from overleaf_linked_reports where user_id = p_user_id;/);
  assert.match(sql, /revoke all on function public\.delete_user_account_data\(uuid\) from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.delete_user_account_data\(uuid\) to service_role;/);
});

test("rollback 0167 restores milestone comments with OVERRIDING SYSTEM VALUE and removes the archive copies", () => {
  const sql = code(rollback0167Path);
  assert.match(sql, /insert into (?:public\.)?comments\s+overriding system value\s+select/i);
  assert.match(sql, /delete from legacy_archive\.comments_personal\s+where resource_type = 'milestone'/i);
});

test("rollback 0167 moves sync tables and functions back and re-creates the sync triggers", () => {
  const sql = code(rollback0167Path);
  assert.match(sql, /'sync_tables', 'sync_tombstones'/);
  assert.match(sql, /'sync_stamp', 'sync_prepare', 'sync_changes'/);
  assert.match(sql, /before insert or update on public\.%I for each row execute function sync_stamp\(\)/);
  assert.match(sql, /after delete on public\.%I for each row execute function sync_tombstone\(\)/);
  assert.match(sql, /before insert on public\.%I for each row execute function sync_untombstone\(\)/);
  assert.match(sql, /create trigger sync_tombstones_purge_user\s+after delete on auth\.users/);
});

test("rollback 0167 has no transaction control and reloads PostgREST", () => {
  const sql = code(rollback0167Path);
  assert.doesNotMatch(sql, /\b(begin|commit|rollback)\s*;/i, "the caller owns the transaction");
  assert.match(sql, /notify pgrst, 'reload schema';/);
});

test("every table each rollback moves gets its grant lines after the move (authenticated CRUD, service_role all)", () => {
  for (const [label, path] of [["0165", rollbackPath], ["0167", rollback0167Path]]) {
    const sql = code(path);
    assert.ok(moveList(sql).length > 0, `${label} rollback moves tables`);
    assert.match(sql, /grant select, insert, update, delete on public\.%I to authenticated/, label);
    assert.match(sql, /grant all on public\.%I to service_role/, label);
    const move = sql.indexOf("set schema public");
    assert.ok(move > 0, `${label} rollback has a move to public`);
    assert.ok(sql.indexOf("to authenticated", move) > move, `${label} authenticated grant follows the move`);
    assert.ok(sql.indexOf("to service_role", move) > move, `${label} service_role grant follows the move`);
  }
});
