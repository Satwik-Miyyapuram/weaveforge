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

/**
 * Tests from release/0.9.7 that name archived tables only to prove the file backends
 * refuse database access. They never reach the server, so they do not count.
 */
const ARCHIVED_HIT_ALLOWED = [
  "apps/web/src/container/test/browser-file-backend.test.ts",
  "apps/web/src/container/test/desktop-file-backend-db-guard.test.ts",
  "apps/web/src/container/test/org-db-guard.test.ts",
  "apps/web/src/container/test/read-only-backend.test.ts",
  "apps/web/src/container/test/read-only-db.test.ts",
  // Later tests that call fakes (a spy client, a SQL recorder), never the server.
  "apps/web/src/backend/test/pglite-client.test.ts",
  "apps/web/src/container/test/shared-read-guard.test.ts",
];

/** SQL with `--` line comments removed, so prose in headers cannot trip a check. */
function code(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/** Table names listed in the `foreach t in array array[ ... ]` move block. */
/** Table names in each `foreach t in array array[...]` or `tables text[] := array[...]` list. */
function tableArrays(sql) {
  return [...sql.matchAll(/(?:foreach t in array array|tables text\[\] := array)\[([\s\S]*?)\]/g)].map((m) => ({
    names: [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]),
    block: sql.slice(m.index, sql.indexOf("$$", m.index)),
  }));
}

/** The first `foreach t in array array[...]` table list. */
function moveList(sql) {
  const match = sql.match(/foreach t in array array\[([\s\S]*?)\]/);
  assert.ok(match, "no `foreach t in array array[...]` move block found");
  return [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

/** The table list of the DO block that moves tables between schemas. */
function setSchemaList(sql) {
  const match = tableArrays(sql).find((a) => /set schema/.test(a.block));
  assert.ok(match, "no table list feeding a SET SCHEMA move found");
  return match.names;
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
  const forward = setSchemaList(code(forwardPath));
  assert.ok(forward.length > 0);
  const rollback = code(rollbackPath);
  const missing = forward.filter((name) => !setSchemaList(rollback).includes(name));
  assert.deepEqual(missing, []);
});

test("rollback grants archived tables to authenticated only, never anon", () => {
  const rollback = code(rollbackPath);
  assert.doesNotMatch(rollback, /grant\s[^;]*\bto\s+anon\b/i);
  assert.match(rollback, /to authenticated/);
});

test("0165 drops the sync triggers on each archived table before moving it", () => {
  const sql = code(forwardPath);
  // Matched by function, so sync_stamp, sync_tombstone, sync_untombstone and any later
  // sync helper are all dropped, whatever the trigger is called.
  assert.match(sql, /p\.proname like 'sync\\_%'\s+or p\.prosrc ilike '%sync\\_tombstones%'/);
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
  // A view on an archive table blocks that table's drop (no CASCADE), so views go first.
  const view = sql.indexOf("drop view");
  assert.ok(view >= 0 && view < table, "view drops must exist and precede table drops");
});

test("0166 drops archive policies before the table drops (held, static order)", () => {
  // A policy can name another archive table (overleaf_linked_reports -> overleaf_connections).
  const sql = code(held0166Path);
  const policy = sql.indexOf("drop policy");
  const table = sql.indexOf("drop table");
  assert.ok(policy >= 0 && policy < table, "policy drops must exist and precede table drops");
});

test("0166 drops legacy_rows_pending_097 before its no-archive-reference guard", () => {
  // The probe reads legacy_archive; with the archive gone it has nothing left to probe.
  const sql = code(held0166Path);
  const drop = sql.indexOf("drop function if exists public.legacy_rows_pending_097()");
  const guard = sql.indexOf("a function still names legacy_archive");
  assert.ok(drop >= 0 && drop < guard, "0166 must drop the probe before the guard");
});

test("0166 hard drop lives only under db/held, never in db/migrations", () => {
  const inMigrations = readdirSync(join(root, "db/migrations")).filter((n) =>
    n.startsWith("0166_"),
  );
  assert.deepEqual(inMigrations, []);
  assert.ok(existsSync(held0166Path));
});

/** The delete_user_account_data body (from its create line to the closing $$;) in sql. */
function accountDeleteFn(sql) {
  const at = sql.indexOf("create or replace function public.delete_user_account_data");
  assert.ok(at >= 0, "delete_user_account_data is not re-created");
  const bodyEnd = sql.indexOf("$$;", sql.indexOf("as $$", at));
  return { at, fn: sql.slice(at, bodyEnd) };
}

test("0166 re-creates delete_user_account_data after the schema drop, before the notify", () => {
  const sql = code(held0166Path);
  const { at } = accountDeleteFn(sql);
  assert.ok(sql.indexOf("drop schema legacy_archive;") < at, "re-create must follow the schema drop");
  assert.ok(at < sql.indexOf("notify pgrst"), "re-create must precede the schema reload");
  assert.match(sql, /revoke all on function public\.delete_user_account_data\(uuid\) from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.delete_user_account_data\(uuid\) to service_role;/);
});

test("0166 account deletion names nothing in legacy_archive (the schema is gone)", () => {
  const { fn } = accountDeleteFn(code(held0166Path));
  assert.doesNotMatch(fn, /legacy_archive/);
});

test("0166 account deletion keeps every live delete of the 0167 version", () => {
  const live = (fn) =>
    [...fn.matchAll(/delete from (?!legacy_archive\.)([a-z_]+(?: [a-z])?)\s+where ([^;]+);/g)].map((m) => `${m[1]} where ${m[2].replace(/\s+/g, " ")}`);
  const before = live(accountDeleteFn(code(held0167Path)).fn);
  const after = live(accountDeleteFn(code(held0166Path)).fn);
  assert.ok(before.length >= 6, "0167 live deletes not found");
  for (const d of before) assert.ok(after.includes(d), `0166 dropped the live delete: ${d}`);
});

test("0166 decision block deletes comments on the user's experiments and check-ins before the author delete", () => {
  const raw = readFileSync(held0166Path, "utf8");
  const start = raw.indexOf("-- DECISION BLOCK");
  const end = raw.indexOf("-- END DECISION BLOCK");
  assert.ok(start > 0 && end > start, "decision block markers missing");
  const block = raw.slice(start, end);
  assert.match(block, /resource_type = 'experiment'[\s\S]*from experiments e where e\.user_id = p_user_id/);
  assert.match(block, /resource_type = 'lab_snapshot'[\s\S]*from lab_snapshots s where s\.user_id = p_user_id/);
  assert.ok(end < raw.indexOf("delete from comments where author_id = p_user_id"), "block must run before the author delete");
  assert.match(code(held0166Path), /if p_user_id is null then\s+raise exception 'user id required';/);
});

test("0166 account deletion removes the user's CRDT history on experiments and check-ins", () => {
  const { fn } = accountDeleteFn(code(held0166Path));
  assert.match(fn, /delete from crdt_updates u\s+where \(u\.resource_type = 'experiment' and u\.resource_id in \(\s*select e\.id from experiments e where e\.user_id = p_user_id\)\)/);
  assert.match(fn, /or \(u\.resource_type = 'lab_snapshot' and u\.resource_id in \(\s*select s\.id from lab_snapshots s where s\.user_id = p_user_id\)\)/);
  assert.match(fn, /set search_path = public, pg_temp/);
});

test("0166 sweeps already-orphaned experiment and check-in threads inside a marked block", () => {
  const raw = readFileSync(held0166Path, "utf8");
  const start = raw.indexOf("-- DECISION BLOCK (one-time sweep");
  const end = raw.indexOf("-- END DECISION BLOCK", start);
  assert.ok(start > 0 && end > start, "sweep block markers missing");
  const block = raw.slice(start, end);
  assert.match(block, /not exists \(select 1 from public\.experiments e where e\.id = c\.resource_id\)/);
  assert.match(block, /not exists \(select 1 from public\.lab_snapshots s where s\.id = c\.resource_id\)/);
  assert.match(block, /delete from public\.crdt_updates u[\s\S]*not exists \(select 1 from public\.experiments e where e\.id = u\.resource_id\)/);
  assert.match(block, /not exists \(select 1 from public\.lab_snapshots s where s\.id = u\.resource_id\)/);
  assert.ok(start > raw.indexOf("drop schema legacy_archive;"), "sweep runs after the archive is gone");
});

test("0166 refuses if any function still names legacy_archive", () => {
  const sql = code(held0166Path);
  const check = sql.indexOf("prosrc ilike '%legacy_archive%'");
  assert.ok(check > accountDeleteFn(sql).at, "check must run after the re-create");
  assert.ok(check < sql.indexOf("notify pgrst"), "check must precede the reload");
  assert.match(sql, /raise exception '0166 refused: a function still names legacy_archive'/);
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
  const raw = readFileSync(held0167Path, "utf8");
  const moved = moveList(raw.slice(raw.indexOf("-- 3. Move the ported tables"), raw.indexOf("-- 4. No live")));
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
  assert.match(header, /(guarded|sees them) only through (its|their) parent row/,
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
    "crdt_updates_project_id_fkey",
  ]) {
    assert.match(sql, new RegExp(con));
  }
  // 0170 already dropped it; requiring it would make 0167 refuse.
  assert.doesNotMatch(sql, /lab_snapshots_project_id_fkey/);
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
  const shown = hits
    .map((h) => relative(root, h).replaceAll("\\", "/"))
    .filter((p) => !ARCHIVED_HIT_ALLOWED.includes(p))
    .sort();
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
  const arrays = tableArrays(sql);
  assert.ok(arrays.length >= 2, "guard and move must both list the tables");
  for (const { names } of arrays) assert.deepEqual([...names].sort(), [...ARCHIVED].sort());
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
    const m = section.match(/(?:foreach t in array array|tables text\[\] := array)\[([\s\S]*?)\]/);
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
  assert.match(sql, /foreach t in array array\['comments', 'crdt_updates'\]/);
  assert.match(sql, /if to_regclass\('legacy_archive\.' \|\| t \|\| '_personal'\) is not null then/);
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
    for (const [, table, between] of sql.matchAll(/insert into\s+(?:legacy_archive\.|public\.)?(\w+)\s+([\s\S]*?)\bselect\b/gi)) {
      // A column list built at run time from every column (%1$s) still copies id.
      const allColumns = /^\s*\(%1\$s\)/;
      if (/^\s*\(/.test(between) && !allColumns.test(between)) continue;
      checked += 1;
      assert.match(between.replace(allColumns, ""), /^\s*overriding system value\s*$/i,
        `${name}: insert into ${table} must use OVERRIDING SYSTEM VALUE before select`);
    }
  }
  // 0165's rollback restores by column name; its own test checks OVERRIDING SYSTEM VALUE.
  assert.ok(checked >= 1, `expected rollback inserts, found ${checked}`);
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

test("rollback 0167 re-adds the two project foreign keys NOT VALID, as the forward drops them", () => {
  const sql = code(rollback0167Path);
  // A uuid foreign key cannot sit on 0170's text lab_snapshots.project_id.
  assert.doesNotMatch(sql, /lab_snapshots_project_id_fkey/);
  for (const [tbl, con] of [
    ["experiments", "experiments_project_id_fkey"],
    ["crdt_updates", "crdt_updates_project_id_fkey"],
  ]) {
    assert.match(sql,
      new RegExp(`alter table ${tbl}\\s+add constraint ${con}\\s+foreign key \\(project_id\\) references projects\\(id\\) on delete cascade not valid`),
      `${con} must be re-added NOT VALID`);
  }
});

// legacy_rows_pending_097(): the 0.9.8 web gate's row probe (wiring is a TODO).
const pending097Path = join(root, "db/migrations/0168_legacy_rows_pending_097.sql");
const rollbackPending097Path = join(root, "db/migrations-rollback/0168_legacy_rows_pending_097.sql");

test("legacy_rows_pending_097 is promoted to db/migrations (applied 2026-12-02), no longer held", () => {
  assert.ok(existsSync(pending097Path), "db/migrations/0168_legacy_rows_pending_097.sql exists");
  assert.ok(!existsSync(join(root, "db/held/0168_legacy_rows_pending_097.sql")));
});

test("legacy_rows_pending_097 is SECURITY DEFINER with an empty search_path and returns boolean", () => {
  const sql = code(pending097Path);
  assert.match(sql, /create or replace function public\.legacy_rows_pending_097\(\)\s+returns boolean/i);
  assert.match(sql, /language plpgsql\s+security definer/i);
  assert.match(sql, /set search_path = ''/);
});

test("legacy_rows_pending_097 reads only the caller's rows: uid from auth.uid(), null uid is NULL (fail closed)", () => {
  const sql = code(pending097Path);
  assert.match(sql, /uid uuid := auth\.uid\(\);/);
  assert.match(sql, /if uid is null then\s+return null;/);
  assert.doesNotMatch(sql, /if uid is null then\s+return false;/);
  assert.match(sql, /execute stmt into hit using uid;/);
});

/** The resource_type list of every `c.resource_type in (...)` in a SQL text. */
function commentTypeLists(sql) {
  return [...sql.matchAll(/c\.resource_type in \(([^)]*)\)/g)].map((m) =>
    [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort(),
  );
}

test("legacy_rows_pending_097 covers the caller's personal comments, live and archived", () => {
  const sql = code(pending097Path);
  const guardTypes = commentTypeLists(code(forwardPath));
  assert.ok(guardTypes.length > 0, "0165 lists personal comment types");
  const probeTypes = commentTypeLists(sql);
  assert.equal(probeTypes.length, 1, "one personal comment type list in the probe");
  for (const list of guardTypes) assert.deepEqual(probeTypes[0], list, "same types 0165 archives");
  assert.match(sql, /from public\.comments c\s+where c\.author_id = uid\s/);
  assert.match(sql, /from legacy_archive\.comments_personal c where c\.author_id = \$1/);
  // The archive copy exists only after 0165: look it up, never reference it blind.
  assert.match(sql, /if to_regclass\('legacy_archive\.comments_personal'\) is not null then/);
  // No live comments table is drift: NULL, never a silent skip.
  assert.match(sql, /if to_regclass\('public\.comments'\) is null then\s+return null;/);
  // Comments are checked only for an unexported caller, after the marker check.
  assert.ok(sql.indexOf("if not unexported then") < sql.indexOf("public.comments"));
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
  assert.match(sql, /insert into (?:public\.)?comments \(%1\$s\) overriding system value\s+select %1\$s from legacy_archive\.comments_personal/i);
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

/** The first DO block of 0165: the guard. */
function guardBlock() {
  const sql = code(forwardPath).trimStart();
  return sql.slice(0, sql.indexOf("$$;", sql.indexOf("$$") + 2));
}

test("0165 guard refuses when legacy_rows_pending_097() is missing (0168 not applied)", () => {
  const guard = guardBlock();
  assert.match(guard, /to_regprocedure\('public\.legacy_rows_pending_097\(\)'\) is null/);
  assert.match(guard, /legacy_rows_pending_097\(\) is missing\. Apply 0168 first\./);
});

test("0165 guard runs legacy_rows_pending_097() as each owner and fails closed on NULL", () => {
  const guard = guardBlock();
  assert.match(guard, /set_config\('request\.jwt\.claim\.sub', \w+::text, true\)/);
  assert.match(guard, /public\.legacy_rows_pending_097\(\)/);
  // Anything other than false (true or NULL) is pending: NULL must never read as clean.
  assert.match(guard, /is distinct from false/);
  // The probe result feeds the same refusal.
  const probe = guard.indexOf("public.legacy_rows_pending_097()", guard.indexOf("set_config('request.jwt.claim.sub'"));
  assert.ok(probe > 0 && probe < guard.search(/if\s+total\s*>\s*0\s+then/i), "probe runs before the refusal");
});

test("0165 guard restores the caller claim it borrowed", () => {
  const guard = guardBlock();
  assert.match(guard, /current_setting\('request\.jwt\.claim\.sub', true\)/);
  const sets = guard.match(/set_config\('request\.jwt\.claim\.sub'/g) ?? [];
  assert.ok(sets.length >= 2, "the claim is set per owner and restored afterwards");
});

test("0165 is idempotent: a table already in legacy_archive is skipped by the guard, not refused", () => {
  const guard = guardBlock();
  assert.match(guard, /to_regclass\('legacy_archive\.' \|\| t\) is not null/);
  // A table in both schemas is split state: refuse.
  assert.match(guard, /is in both public and legacy_archive/);
});

test("0165 is idempotent: a missing live FK is skipped once 0165 has already run", () => {
  const sql = code(forwardPath);
  const fk = sql.slice(sql.indexOf("experiments_related_paper_fkey"));
  assert.match(fk.slice(0, 1500), /to_regclass\('legacy_archive\.papers'\) is not null/);
});

/** Every table 0167 moves; any one in the archive means 0167 ran, fully or in part. */
const PORTED_0167 = [
  "user_settings", "overleaf_connections", "overleaf_linked_reports",
  "overleaf_workshop_sessions", "milestones", "projects", "project_keys",
  "sync_tables", "sync_tombstones",
];

test("0165 refuses to rerun after 0167 moved any of its tables", () => {
  const guard = guardBlock();
  for (const t of PORTED_0167) assert.match(guard, new RegExp(`'${t}'`), t);
  assert.match(guard, /to_regclass\('legacy_archive\.' \|\| t\) is not null then\s+raise exception '0165 refused: 0167 is applied/);
});

test("rollback 0165 refuses while any 0167 table is archived", () => {
  const sql = code(rollbackPath).trimStart();
  assert.match(sql, /^do\s+\$\$/i, "first statement is the 0167 check");
  const first = sql.slice(0, sql.indexOf("$$;", sql.indexOf("$$") + 2));
  for (const t of PORTED_0167) assert.match(first, new RegExp(`'${t}'`), t);
  assert.match(first, /roll back 0167 first/i);
});

test("0165 guard refuses outside one transaction, before it reads anything", () => {
  const guard = guardBlock();
  const check = guard.indexOf("transaction_timestamp() = statement_timestamp()");
  assert.ok(check > 0, "single-transaction check present");
  assert.ok(check < guard.indexOf("lock table"), "check comes before the locks");
});

test("0165 guard locks the 21 tables, comments and crdt_updates before any count", () => {
  const guard = guardBlock();
  assert.match(guard, /lock table public\.%I in access exclusive mode/);
  assert.match(guard, /lock table public\.comments, public\.crdt_updates in exclusive mode/);
  const firstCount = guard.search(/select count\(/);
  assert.ok(guard.indexOf("lock table public.comments") < firstCount, "locks precede the counts");
  const tables = guard.match(/tables text\[\] := array\[([\s\S]*?)\];/);
  assert.ok(tables, "guard declares its table list");
  for (const t of ARCHIVED) assert.match(tables[1], new RegExp(`'${t}'`), t);
});

test("0165 guard refuses when a live view or policy reads an archived table", () => {
  const guard = guardBlock();
  assert.match(guard, /join pg_rewrite r on r\.oid = d\.objid/);
  assert.match(guard, /join pg_policy pol on pol\.oid = d\.objid/);
  assert.match(guard, /live objects still read archived tables/);
});

test("0165 guard refuses rows with no owner and personal comments with no author", () => {
  const guard = guardBlock();
  assert.match(guard, /where coalesce\(%s\) is null/);
  assert.match(guard, /where o\.uid is null/);
  assert.match(guard, /row\(s\) with no owner/);
  assert.match(guard, /and c\.author_id is null;/);
  // Parent joins are left joins, so an orphan child shows up as a row with no owner.
  assert.doesNotMatch(guard, /from public\.(paper_tags|reading_list_items|project_integrations) x join/);
});

test("0165 guard and account deletion use every owner column, not only the first", () => {
  const sql = code(forwardPath);
  assert.doesNotMatch(sql, /limit 1;/, "no first-column pick");
  assert.match(guardBlock(), /' union all '/);
  assert.match(sql, /string_agg\(format\('%I = \$1', c\.column_name\), ' or '\)/);
});

test("0165 guard checks auth.uid() reads the borrowed claim before trusting the probe", () => {
  const guard = guardBlock();
  const check = guard.indexOf("if auth.uid() is distinct from u then");
  assert.ok(check > 0);
  assert.ok(check < guard.indexOf("if public.legacy_rows_pending_097() is distinct from false then"));
});

test("0165 deletes live comments and CRDT rows only once their fresh copy is archived", () => {
  const sql = code(forwardPath);
  for (const [live, copy, alias] of [["comments", "comments_personal", "c"], ["crdt_updates", "crdt_updates_personal", "u"]]) {
    const refresh = sql.indexOf(`delete from legacy_archive.${copy} a`);
    const insert = sql.indexOf(`insert into legacy_archive.${copy}`);
    const del = sql.indexOf(`delete from public.${live} ${alias}`);
    assert.ok(refresh > 0 && refresh < insert && insert < del, `${live}: refresh, copy, then delete`);
    assert.match(sql.slice(del, del + 400), new RegExp(`and exists \\(select 1 from legacy_archive\\.${copy} a where a\\.id = ${alias}\\.id\\)`));
  }
});

test("0165 guard counts CRDT edits written after the document owner's export", () => {
  const sql = code(forwardPath);
  const check = sql.indexOf("from public.crdt_updates u\n         join %s d on d.id = u.resource_id");
  assert.ok(check > 0, "crdt guard query missing");
  assert.ok(check < sql.indexOf("if total > 0 then"), "crdt guard runs before the refusal");
  assert.match(sql.slice(check, check + 400), /u\.created_at > p\.exported_097_at/);
  assert.ok(sql.includes("raise exception '0165 refused: % is in neither public nor legacy_archive'"), "a missing document table refuses");
  for (const pair of ["vault_page:vault_pages", "report_section:report_sections", "log_entry:log_entries"]) {
    assert.ok(sql.includes(`'${pair}'`), `crdt guard covers ${pair}`);
  }
});

test("0165 drops every sync trigger on the moved tables and checks none is left", () => {
  const sql = code(forwardPath);
  assert.match(sql, /p\.proname like 'sync\\_%'/);
  assert.match(sql, /sync trigger\(s\) still on archived tables/);
});

test("rollback 0165 restores comments and crdt_updates by column name", () => {
  const sql = code(rollbackPath);
  assert.doesNotMatch(sql, /select \* from legacy_archive/);
  assert.match(sql, /'insert into public\.%1\$I \(%2\$s\) overriding system value/);
});

test("rollback 0165 refuses a table found in neither schema before granting", () => {
  const sql = code(rollbackPath);
  const check = sql.indexOf("is in neither legacy_archive nor public");
  assert.ok(check > 0 && check < sql.indexOf("grant select, insert, update, delete on public.%I"));
});
/** The first DO block of a file: its guard. */
function firstBlock(path) {
  const sql = code(path);
  const start = sql.indexOf("do $$");
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("$$", start) + 2));
}

test("0167 guard matches the 0165 guard: one transaction, 0165 applied, locks, live readers", () => {
  const guard = firstBlock(held0167Path);
  assert.match(guard, /if transaction_timestamp\(\) = statement_timestamp\(\) then\s+raise exception '0167 refused: run it inside one transaction/);
  assert.match(guard, /to_regclass\('legacy_archive\.papers'\) is null/);
  assert.match(guard, /Apply 0165 first/);
  assert.match(guard, /execute format\('lock table public\.%I in access exclusive mode', t\)/);
  assert.match(guard, /lock table public\.comments in exclusive mode/);
  assert.match(guard, /d\.classid = 'pg_rewrite'::regclass/, "a live view reading a moved table refuses");
  assert.match(guard, /d\.classid = 'pg_policy'::regclass/, "a policy reading a moved table refuses");
  assert.match(guard, /live objects still read moved tables/);
  // 0165's policies on archived tables are not live; the dev-DB dry run refused on them.
  assert.equal((guard.match(/relnamespace <> 'legacy_archive'::regnamespace/g) ?? []).length, 2,
    "both dependency checks must skip objects already in legacy_archive");
});

test("0167 guard checks every owner column, refuses owner-less rows, and counts a null timestamp as changed", () => {
  const guard = firstBlock(held0167Path);
  assert.doesNotMatch(guard, /\blimit 1\b/, "the guard must not pick one owner column");
  assert.match(guard, /' union all '/);
  assert.match(guard, /where coalesce\(%s\) is null/);
  assert.match(guard, /has % row\(s\) with no owner/);
  assert.match(guard, /o\.changed is null or o\.changed > p\.exported_097_at/);
  assert.match(guard, /from public\.project_keys x left join public\.projects p on p\.id = x\.project_id/,
    "project_keys has no owner column, so it is checked through its project");
  assert.doesNotMatch(guard, /if cols is null then\s+continue/, "a table with no owner must refuse, not be skipped");
  assert.match(guard, /milestone comment\(s\) have no author/);
});

test("0167 and rollback 0167 account deletion match every owner column, not the first", () => {
  for (const path of [held0167Path, rollback0167Path]) {
    const { fn } = accountDeleteFn(code(path));
    assert.doesNotMatch(fn, /\blimit 1\b/, `${path}: delete must not pick one owner column`);
    assert.match(fn, /string_agg\(format\('%I = \$1', c\.column_name\), ' or '\)/, `${path}: delete ORs every owner column`);
  }
});

test("0168 probe checks every owner column of a table, not the first", () => {
  const sql = code(pending097Path);
  assert.doesNotMatch(sql, /\blimit 1\b/);
  assert.match(sql, /string_agg\(format\('%I = \$1', c\.column_name\), ' or '\)/);
});

test("0166 refuses unless 0165 and 0167 are applied", () => {
  const guard = firstBlock(held0166Path);
  assert.ok(code(held0166Path).indexOf("do $$") < code(held0166Path).indexOf("drop schema legacy_archive"),
    "the guard must run before the drop");
  assert.match(guard, /to_regclass\('legacy_archive\.papers'\) is null/);
  assert.match(guard, /to_regclass\('legacy_archive\.projects'\) is null/);
  assert.match(guard, /0166 refused/);
});

test("0167 header no longer says its rollback is missing", () => {
  const raw = readFileSync(held0167Path, "utf8");
  assert.doesNotMatch(raw, /Rollback for this file is not written yet/);
  assert.match(raw, /db\/migrations-rollback\/0167_archive_ported_tables\.sql/);
});

test("rollback 0167 restores milestone comments by column name", () => {
  const sql = code(rollback0167Path);
  assert.doesNotMatch(sql, /select a\.\* from legacy_archive\.comments_personal/);
  assert.match(sql, /insert into public\.comments \(%1\$s\) overriding system value/);
});

// 0170: check-ins key their project by folder name (files mode), so project_id is text.
const labSnapshotsTextPath = join(root, "db/migrations/0170_lab_snapshots_project_text.sql");
const rollbackLabSnapshotsTextPath = join(root, "db/migrations-rollback/0170_lab_snapshots_project_text.sql");

test("0170 makes lab_snapshots.project_id text and drops its foreign key into projects", () => {
  const sql = code(labSnapshotsTextPath);
  assert.match(sql, /alter table public\.lab_snapshots drop constraint if exists lab_snapshots_project_id_fkey;/);
  assert.match(sql, /alter table public\.lab_snapshots alter column project_id type text using project_id::text;/);
  assert.ok(sql.indexOf("drop constraint") < sql.indexOf("type text"), "the uuid foreign key must go before the type change");
  assert.match(sql, /notify pgrst, 'reload schema';\s*$/);
});

test("rollback 0170 refuses folder-name rows, then restores the uuid column and its foreign key NOT VALID", () => {
  const sql = code(rollbackLabSnapshotsTextPath);
  const guard = sql.indexOf("0170 rollback refused");
  assert.ok(guard > 0 && guard < sql.indexOf("type uuid"), "the guard must run before the type change");
  assert.match(sql, /alter table public\.lab_snapshots alter column project_id type uuid using project_id::uuid;/);
  assert.match(sql, /if not exists \(select 1 from pg_constraint where conname = 'lab_snapshots_project_id_fkey'\) then/);
  assert.match(sql, /foreign key \(project_id\) references public\.projects\(id\) on delete cascade not valid/);
});
