# Held migrations

Migrations that are written and reviewed but must not run yet, because a
release they depend on has not shipped. Nothing applies this folder: the
migration scripts read `db/migrations/` only.

Each file keeps a number that is free in `db/migrations/`
(`scripts/lib/test/migration-numbers.test.mjs` fails on a clash), and its
header says what it waits for.

## Promoting a held migration

1. Check that what the header waits for has happened.
2. If `db/migrations/` has since used the number, renumber the file (and its
   `.rollback.sql`) to the next free one.
3. Move both files into `db/migrations/` and add a line to its README.
4. Apply it like any migration: ask first, it is a production write.

| File | Waits for |
| --- | --- |
| `0163_legacy_write_revoke.sql` | The 0.9.4 release, with `SDK_INBOX=1` set on the relay first |
| `0165_drop_personal_tables.sql` | 0164 applied (`profiles.exported_097_at` and `mark_exported_097()`), 0168 applied (the guard runs `legacy_rows_pending_097()` as each owner), the functions in its header rechecked on Dev with `scripts/check-archived-function-refs.sql`, and a pg_dump taken. Its rollback is `db/migrations-rollback/0165_drop_personal_tables.sql` |
| `0166_drop_legacy_archive.sql` | 1.0.0 in production for a full release cycle, no archive row needed, and a pg_dump taken. Irreversible |
| `0167_archive_ported_tables.sql` | RELAY-PORT (`feat/098-relay-port`) merged and released, 0165 applied, the 0.9.7 plan-feed auto-publish live, sdk/projects answering 410, and a pg_dump taken |
