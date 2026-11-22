// Static checks on the personal-table archive migration (0165) and its rollback.
// Nothing here touches a database: the SQL is only read and parsed.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root =
  process.env.DROP_MIG_ROOT ??
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const forwardPath = join(root, "db/migrations/0165_drop_personal_tables.sql");
const rollbackPath = join(root, "db/migrations-rollback/0165_drop_personal_tables.sql");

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

test("0165 never uses CASCADE", () => {
  assert.doesNotMatch(code(forwardPath), /cascade/i);
});

test("0165 never drops a table", () => {
  assert.doesNotMatch(code(forwardPath), /drop\s+table/i);
});

test("every table 0165 moves into legacy_archive is moved back by the rollback", () => {
  const forward = moveList(code(forwardPath));
  assert.ok(forward.length > 0);
  const rollback = code(rollbackPath);
  const missing = forward.filter((name) => !moveList(rollback).includes(name));
  assert.deepEqual(missing, []);
});

test("0166 hard drop lives only under db/held, never in db/migrations", () => {
  const inMigrations = readdirSync(join(root, "db/migrations")).filter((n) =>
    n.startsWith("0166_"),
  );
  assert.deepEqual(inMigrations, []);
  assert.ok(existsSync(join(root, "db/held/0166_drop_legacy_archive.sql")));
});
