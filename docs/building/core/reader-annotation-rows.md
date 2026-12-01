# Reader annotation rows (`reader::annotation_rows`)

Rust: `crates/wf-core/src/reader/annotation_rows.rs`.
Caller: `crates/wf-core/src/repos/reader_annotations.rs` (the reader annotation repo's step engine). No wasm export and no TS shim: the annotation repo in `apps/web/src/features/reader/infrastructure/parts-1.ts` gets domain rows from that engine.

Pure logic: maps a stored annotation row (snake_case columns) to the domain `ReaderAnnotation`.

## Exports

| TS | Rust | Notes |
| --- | --- | --- |
| — (Rust only) | `to_domain(row) -> Result<ReaderAnnotation, String>` | Errs on an unknown type. |

`ReaderAnnotationRow` (Rust) is the stored row shape. Its `kind` field serialises as `type`.

## Rules

- Error text: `Invalid annotation type in store: {type}`. The repo engine passes it up as the step error.
- `syncState`: kept when `is_annotation_sync_state` accepts it, otherwise `"local"`.
- `zoteroVersion`: `null` when absent.
- `comment`: always set (`Some`).
- `tags` and `anchor`: default to an empty list and an empty object when absent.

## Parity notes

- Rust reads absent `sync_state` and `zotero_version` with serde defaults, so absent and null take the same path.
- `anchor` default serialisation is unverified against the TS `anchor ?? {}` for every `CombinedPdfAnchor` variant.
