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

| File | Reserved # | Waits for & promotion status |
| --- | --- | --- |
| `0163_legacy_write_revoke.sql` | `0163` (free in `db/migrations/`, last live is `0171`) | **Pre-archive write freeze.** Requires `SDK_INBOX=1` enabled on the relay first (otherwise `sdk_metrics.rs` writes as the user and fails). If promoting ahead of `0165`, verify `SDK_INBOX=1` in production and renumber only if `0163` is later claimed; if `0165` + `0167` archive all legacy tables directly in one cutover, `0163` is formally superseded and can be removed after `0167` runs. Its rollback is `db/held/0163_legacy_write_revoke.rollback.sql`. |
| `0165_drop_personal_tables.sql` | `0165` (free in `db/migrations/`) | **Archive personal user-owned tables into `legacy_archive` (reversible).** Requires: (1) `0164` applied (`profiles.exported_097_at`, `mark_exported_097()`), (2) `0168` applied (`legacy_rows_pending_097()` returns `false` for every live owner), (3) `RELAY-PORT` (`feat/098-relay-port`) merged and released with 0.9.7 plan-feed auto-publish live and `/api/sdk/projects` returning `410`, (4) header functions rechecked on Dev with `scripts/check-archived-function-refs.sql`, (5) production `pg_dump` taken and explicit user confirmation obtained. Apply **before** `0167`. Its rollback is `db/migrations-rollback/0165_drop_personal_tables.sql`. |
| `0167_archive_ported_tables.sql` | `0167` (free in `db/migrations/`) | **Archive ported relay/sync tables into `legacy_archive` (reversible).** Requires: (1) `RELAY-PORT` merged and released, (2) `0165` applied and verified in production for a full release cycle, (3) 0.9.7 plan-feed auto-publish live and `/api/sdk/projects` answering `410`, (4) `0170` applied (`lab_snapshots.project_id` FK dropped), (5) production `pg_dump` taken and explicit user confirmation obtained. Apply **after** `0165` and **before** `0166`. Its rollback is `db/migrations-rollback/0167_archive_ported_tables.sql` (must run before rolling back `0165`). |
| `0166_drop_legacy_archive.sql` | `0166` (free in `db/migrations/`) | **Post-1.0.0 release-cycle hard drop of `legacy_archive` (IRREVERSIBLE — stays in `db/held/` for 1.0.0).** Promotion trigger for `1.0.x`: (1) both `0165` and `0167` applied (the guard refuses if `legacy_archive.papers` or `legacy_archive.projects` is absent), (2) WeaveForge `1.0.0` has run in production for a full release cycle with zero archive reads or support restore requests, (3) a fresh `pg_dump` is archived off-box, (4) explicit user sign-off is obtained before moving out of `db/held/` and running. |

## Numbering & promotion order note

The reserved numbers (`0163`, `0165`, `0166`, `0167`) do not collide with any
file in `db/migrations/` (verified by `scripts/lib/test/migration-numbers.test.mjs`).
Note that **execution order is `0163` (optional/superseded) → `0165` → `0167` → `0166`**:
because `0166` sorts numerically before `0167`, **never** promote `0166` into
`db/migrations/` until `0167` has already been applied (or renumber `0166` above
`0167` when promoting in `1.0.x`).
