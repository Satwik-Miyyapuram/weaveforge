//! Ink note stroke paths and chunk ids. Port of the path and id half of
//! `packages/core/src/ink/parts-2.ts` (`isInkNoteId` to `nextInkChunkId`).
//!
//! Every markdown note can hold ink. Its strokes live in a folder named after the
//! note's file: `notes/foo.note.md` keeps its pages in `notes/foo.note.ink/page-<n>.inkb`,
//! and a legacy `notes/foo.ink.md` in `notes/foo.ink/`. The pair is made by file
//! name alone, so a note whose id changes still finds its strokes.

use serde::Serialize;

use crate::sync::ink_note::{ink_page_number, is_ink_chunk_id};
use crate::workspace::safe_workspace_path;

/// The old top-level `.ink/<weaveforge-id>/` folder. Read only by the one-time
/// migration into the per-note folder; nothing finds strokes here any more.
pub const LEGACY_INK_DIR: &str = ".ink";

/// The extension of an ink note's text file.
pub const INK_NOTE_EXT: &str = ".ink.md";

/// The extension of an ink note's strokes folder.
pub const INK_STROKES_DIR_EXT: &str = ".ink";

/// Chunk file extension: one page, columnar binary, compressed.
pub const INK_CHUNK_EXT: &str = ".inkb";

/// The note and chunk a strokes path names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InkChunkPath {
    /// The note's path: `foo.note.ink` names `foo.note.md`, a bare `foo.ink` names `foo.ink.md`.
    pub note_path: String,
    /// The chunk id, the filename without its extension.
    pub chunk_id: String,
}

/// Whether `id` is safe to weave into a path: 1 to 64 ASCII letters, digits, `_` or `-`.
#[must_use]
pub fn is_ink_note_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Whether a folder name holds ink strokes: `foo.ink`, or the legacy `.ink`.
#[must_use]
pub fn is_ink_strokes_segment(segment: &str) -> bool {
    segment.ends_with(INK_STROKES_DIR_EXT)
}

/// A canvas board's file extension; its strokes sit in `<name>.canvas.ink`.
const CANVAS_EXT: &str = ".canvas";

/// The folder beside a note that holds its pages: drop `.md`, then add `.ink`
/// unless the name already ends in it. `x/foo.note.md` -> `x/foo.note.ink`,
/// `x/foo.md` -> `x/foo.ink`, and a legacy `x/foo.ink.md` -> `x/foo.ink`.
/// A canvas keeps its whole name: `x/foo.canvas` -> `x/foo.canvas.ink`.
///
/// # Errors
///
/// Fails when `note_path` is not a normalized, workspace-relative `<name>.md`
/// or `<name>.canvas` path.
pub fn ink_strokes_dir(note_path: &str) -> Result<String, String> {
    if let Some(name) = note_path.strip_suffix(CANVAS_EXT) {
        let usable = !name.is_empty()
            && !name.ends_with('/')
            && safe_workspace_path(note_path).as_deref() == Ok(note_path);
        if !usable {
            return Err(unusable("note path", note_path));
        }
        return Ok(format!("{note_path}{INK_STROKES_DIR_EXT}"));
    }
    let stem = note_path.strip_suffix(".md").unwrap_or_default();
    let name = stem.rsplit('/').next().unwrap_or_default();
    let usable = !name.is_empty()
        && name != INK_STROKES_DIR_EXT
        && safe_workspace_path(note_path).as_deref() == Ok(note_path);
    if !usable {
        return Err(unusable("note path", note_path));
    }
    if stem.ends_with(INK_STROKES_DIR_EXT) {
        Ok(stem.to_owned())
    } else {
        Ok(format!("{stem}{INK_STROKES_DIR_EXT}"))
    }
}

/// The other note whose strokes folder is the same as `note_path`'s: `x/foo.md` and
/// the legacy `x/foo.ink.md` both keep theirs in `x/foo.ink`. When both notes exist,
/// the folder is not one note's to trash or move. `None` when no other name maps there.
///
/// # Errors
///
/// Fails as [`ink_strokes_dir`] does.
pub fn ink_strokes_dir_sharer(note_path: &str) -> Result<Option<String>, String> {
    let dir = ink_strokes_dir(note_path)?;
    let other = if note_path == format!("{dir}.md") {
        dir.strip_suffix(INK_STROKES_DIR_EXT)
            .map(|stem| format!("{stem}.md"))
    } else {
        Some(format!("{dir}.md"))
    };
    Ok(other.filter(|other| ink_strokes_dir(other).as_deref() == Ok(dir.as_str())))
}

/// `x/foo.ink/page-<n>.inkb`, one page of one note.
///
/// # Errors
///
/// Fails when `chunk_id` is not a chunk id, or `note_path` is not an ink note path.
pub fn ink_chunk_path(note_path: &str, chunk_id: &str) -> Result<String, String> {
    if !is_ink_chunk_id(chunk_id) {
        return Err(unusable("chunk id", chunk_id));
    }
    Ok(format!(
        "{}/{chunk_id}{INK_CHUNK_EXT}",
        ink_strokes_dir(note_path)?
    ))
}

/// `.ink/<weaveforge-id>`: where strokes lived before they moved beside their note.
/// Only the one-time migration reads it.
///
/// # Errors
///
/// Fails when `note_id` is not a safe id.
pub fn legacy_ink_dir(note_id: &str) -> Result<String, String> {
    if !is_ink_note_id(note_id) {
        return Err(unusable("note id", note_id));
    }
    Ok(format!("{LEGACY_INK_DIR}/{note_id}"))
}

fn unusable(what: &str, id: &str) -> String {
    // JSON string quoting matches the JS `JSON.stringify` in the error text.
    let quoted = serde_json::to_string(id).unwrap_or_default();
    format!("ink: unusable {what} {quoted}")
}

/// The note and chunk a strokes path names, or `None` for anything else,
/// including a page in the legacy `.ink/<id>/` folder.
///
/// Leading slashes are ignored, as the TypeScript does.
#[must_use]
pub fn parse_ink_chunk_path(path: &str) -> Option<InkChunkPath> {
    let (dir, file) = path.trim_start_matches('/').rsplit_once('/')?;
    let chunk_id = file.strip_suffix(INK_CHUNK_EXT)?;
    if !is_ink_chunk_id(chunk_id) {
        return None;
    }
    // `foo.note.ink` belongs to `foo.note.md`; a bare `foo.ink` to the legacy
    // `foo.ink.md` (a plain `foo.md` shares that folder, so the name is ambiguous).
    let stem = dir.strip_suffix(INK_STROKES_DIR_EXT)?;
    let note_path = if stem.ends_with(CANVAS_EXT) {
        stem.to_owned()
    } else if stem.rsplit('/').next().is_some_and(|n| n.contains('.')) {
        format!("{stem}.md")
    } else {
        format!("{dir}.md")
    };
    if ink_strokes_dir(&note_path).ok()? != dir {
        return None;
    }
    Some(InkChunkPath {
        note_path,
        chunk_id: chunk_id.to_owned(),
    })
}

/// The chunk id a filename names, or `None` when it is not `<chunk id>.inkb`.
#[must_use]
pub fn chunk_id_of_file_name(name: &str) -> Option<&str> {
    let id = name.strip_suffix(INK_CHUNK_EXT)?;
    is_ink_chunk_id(id).then_some(id)
}

/// Blob bucket that holds ink chunks: the bucket the vault's assets already use, so the
/// bucket's policy, keyed on the user's prefix, covers them too.
pub const INK_CHUNK_BUCKET: &str = "vault-assets";

/// Content type of a chunk blob.
pub const INK_CHUNK_CONTENT_TYPE: &str = "application/octet-stream";

/// Where and how a chunk blob is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InkChunkBlobSpec {
    /// The bucket the chunk lives in.
    pub bucket: &'static str,
    /// The content type the chunk is uploaded with.
    pub content_type: &'static str,
}

/// The bucket and content type every chunk blob is stored with.
#[must_use]
pub fn ink_chunk_blob_spec() -> InkChunkBlobSpec {
    InkChunkBlobSpec {
        bucket: INK_CHUNK_BUCKET,
        content_type: INK_CHUNK_CONTENT_TYPE,
    }
}

/// `<user>/<weaveforge-id>/ink/<chunk id>.inkb`: where one chunk sits in the blob bucket, under the
/// user's prefix, beside the vault's other assets.
///
/// # Errors
///
/// Fails when `note_id` is not a safe id, or `chunk_id` is not a chunk id.
pub fn ink_chunk_blob_key(user_id: &str, note_id: &str, chunk_id: &str) -> Result<String, String> {
    if !is_ink_note_id(note_id) {
        return Err(unusable("note id", note_id));
    }
    if !is_ink_chunk_id(chunk_id) {
        return Err(unusable("chunk id", chunk_id));
    }
    Ok(format!("{user_id}/{note_id}/ink/{chunk_id}{INK_CHUNK_EXT}"))
}

/// The chunk ids named by a folder listing: the `<chunk id>.inkb` files among `paths`, with
/// `page-<n>` ids in number order first and any legacy ULID ids after them, sorted.
/// Anything else in the folder, such as a thumbnail, is skipped.
#[must_use]
pub fn ink_chunk_ids_in_listing(paths: &[String]) -> Vec<String> {
    let mut ids: Vec<String> = paths
        .iter()
        .filter_map(|path| {
            let name = path.rsplit('/').next().unwrap_or_default();
            chunk_id_of_file_name(name).map(str::to_owned)
        })
        .collect();
    ids.sort_by(|a, b| {
        let key = |id: &str| (ink_page_number(id).unwrap_or(u32::MAX), id.to_owned());
        key(a).cmp(&key(b))
    });
    ids
}

/// The id for a new page: `page-<n>` one past the highest page number among `existing`
/// (`page-1` when there is none). Legacy ULID ids do not count.
#[must_use]
pub fn next_ink_chunk_id(existing: &[String]) -> String {
    let top = existing
        .iter()
        .filter_map(|id| ink_page_number(id))
        .max()
        .unwrap_or(0);
    format!("page-{}", top.saturating_add(1))
}

#[cfg(test)]
mod tests {
    use super::{
        InkChunkBlobSpec, InkChunkPath, ink_chunk_blob_key, ink_chunk_blob_spec,
        ink_chunk_ids_in_listing, ink_chunk_path, ink_strokes_dir, ink_strokes_dir_sharer,
        is_ink_note_id, is_ink_strokes_segment, legacy_ink_dir, next_ink_chunk_id,
        parse_ink_chunk_path,
    };
    use crate::sync::ink_note::is_ink_chunk_id;

    const CHUNK_A: &str = "01JABC0DEF0GH0JK0MN0PQ0RST";

    #[test]
    fn the_other_note_that_names_the_same_strokes_folder() {
        for (note, other) in [
            ("notes/foo.md", "notes/foo.ink.md"),
            ("notes/foo.ink.md", "notes/foo.md"),
            ("notes/foo.note.md", "notes/foo.note.ink.md"),
            ("foo.md", "foo.ink.md"),
        ] {
            assert_eq!(
                ink_strokes_dir_sharer(note),
                Ok(Some(other.to_owned())),
                "{note}"
            );
            assert_eq!(ink_strokes_dir(other), ink_strokes_dir(note), "{note}");
        }
        // `foo.ink.md` keeps its pages in `foo.ink`, so nothing else names `foo.ink.ink`.
        assert_eq!(ink_strokes_dir_sharer("notes/foo.ink.ink.md"), Ok(None));
        assert!(ink_strokes_dir_sharer("notes/.ink.md").is_err());
        assert!(ink_strokes_dir_sharer("../foo.md").is_err());
    }

    #[test]
    fn strokes_sit_in_a_folder_named_after_the_note_file() {
        assert_eq!(
            ink_strokes_dir("p/notes/foo.ink.md"),
            Ok("p/notes/foo.ink".to_owned())
        );
        let path = ink_chunk_path("p/notes/foo.ink.md", CHUNK_A).unwrap_or_default();
        assert_eq!(path, format!("p/notes/foo.ink/{CHUNK_A}.inkb"));
        assert_eq!(
            parse_ink_chunk_path(&path),
            Some(InkChunkPath {
                note_path: "p/notes/foo.ink.md".to_owned(),
                chunk_id: CHUNK_A.to_owned(),
            })
        );
        assert_eq!(parse_ink_chunk_path("notes/foo.ink/not-a-chunk.inkb"), None);
        assert_eq!(
            parse_ink_chunk_path(&format!("notes/foo/{CHUNK_A}.inkb")),
            None
        );
        assert_eq!(
            parse_ink_chunk_path(&format!("notes/foo.ink/x/{CHUNK_A}.inkb")),
            None
        );
        assert_eq!(parse_ink_chunk_path(""), None);
    }

    #[test]
    fn every_markdown_note_has_a_strokes_folder_beside_it() {
        for (note, dir) in [
            ("notes/foo.note.md", "notes/foo.note.ink"),
            ("notes/foo.paper.md", "notes/foo.paper.ink"),
            ("notes/foo.md", "notes/foo.ink"),
            ("foo.md", "foo.ink"),
            ("notes/foo.v2.note.md", "notes/foo.v2.note.ink"),
            // A legacy ink note keeps the folder it always had.
            ("notes/foo.ink.md", "notes/foo.ink"),
        ] {
            assert_eq!(ink_strokes_dir(note), Ok(dir.to_owned()), "{note}");
        }
        let path = ink_chunk_path("p/foo.note.md", CHUNK_A).unwrap_or_default();
        assert_eq!(path, format!("p/foo.note.ink/{CHUNK_A}.inkb"));
        assert_eq!(
            parse_ink_chunk_path(&path),
            Some(InkChunkPath {
                note_path: "p/foo.note.md".to_owned(),
                chunk_id: CHUNK_A.to_owned(),
            })
        );
    }

    #[test]
    fn a_canvas_keeps_its_strokes_in_a_folder_of_its_own() {
        // `foo.canvas.ink`, so a `foo.md` beside it keeps its own `foo.ink`.
        assert_eq!(
            ink_strokes_dir("p/foo.canvas"),
            Ok("p/foo.canvas.ink".to_owned())
        );
        let path = ink_chunk_path("p/foo.canvas", CHUNK_A).unwrap_or_default();
        assert_eq!(path, format!("p/foo.canvas.ink/{CHUNK_A}.inkb"));
        assert_eq!(
            parse_ink_chunk_path(&path),
            Some(InkChunkPath {
                note_path: "p/foo.canvas".to_owned(),
                chunk_id: CHUNK_A.to_owned(),
            })
        );
        for bad in ["p/.canvas", "../foo.canvas", "p//foo.canvas"] {
            assert!(ink_strokes_dir(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_old_id_keyed_folder_is_not_a_strokes_folder() {
        // `.ink/<id>/` is read only by the one-time migration, never as a note's strokes.
        assert_eq!(
            parse_ink_chunk_path(&format!(".ink/01JNOTE/{CHUNK_A}.inkb")),
            None
        );
        assert_eq!(parse_ink_chunk_path(&format!(".ink/{CHUNK_A}.inkb")), None);
        assert_eq!(legacy_ink_dir("01JNOTE"), Ok(".ink/01JNOTE".to_owned()));
    }

    #[test]
    fn only_a_safe_markdown_note_path_names_a_strokes_folder() {
        for bad in [
            "p/foo.txt",
            "p/foo.ink",
            "p/.md",
            "../foo.md",
            "../foo.ink.md",
            "/p/foo.ink.md",
            "p/.ink.md",
            "",
            "C:/foo.ink.md",
            "p//foo.ink.md",
        ] {
            assert!(
                matches!(ink_strokes_dir(bad), Err(e) if e.contains("unusable note path")),
                "{bad}"
            );
        }
        assert_eq!(
            parse_ink_chunk_path(&format!("../x.ink/{CHUNK_A}.inkb")),
            None
        );
        assert_eq!(
            parse_ink_chunk_path(&format!("p/.ink/{CHUNK_A}.inkb")),
            None
        );
    }

    #[test]
    fn path_shaped_ids_are_refused() {
        assert!(is_ink_note_id("01JNOTE"));
        assert!(!is_ink_note_id("../escape"));
        assert!(!is_ink_note_id("a/b"));
        assert!(!is_ink_note_id(""));
        assert!(is_ink_note_id(&"a".repeat(64)));
        assert!(!is_ink_note_id(&"a".repeat(65)));
        assert!(matches!(
            legacy_ink_dir("../escape"),
            Err(e) if e.contains("unusable note id")
        ));
        assert!(matches!(
            ink_chunk_path("p/foo.ink.md", "../../etc/passwd"),
            Err(e) if e.contains("unusable chunk id")
        ));
    }

    #[test]
    fn a_folder_segment_ending_in_dot_ink_holds_strokes() {
        assert!(is_ink_strokes_segment("foo.ink"));
        assert!(is_ink_strokes_segment(".ink"));
        assert!(!is_ink_strokes_segment("foo.ink.md"));
        assert!(!is_ink_strokes_segment("ink"));
        assert!(!is_ink_strokes_segment("foo.inkb"));
    }

    #[test]
    fn a_new_page_is_numbered_one_past_the_highest() {
        assert_eq!(next_ink_chunk_id(&[]), "page-1");
        let ids = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(next_ink_chunk_id(&ids(&["page-1", "page-2"])), "page-3");
        assert_eq!(next_ink_chunk_id(&ids(&["page-7", "page-2"])), "page-8");
        assert_eq!(
            next_ink_chunk_id(&ids(&[CHUNK_A, "page-1"])),
            "page-2",
            "a legacy id does not count"
        );
        assert_eq!(next_ink_chunk_id(&ids(&[CHUNK_A])), "page-1");
        assert!(is_ink_chunk_id(&next_ink_chunk_id(&ids(&["page-41"]))));
    }

    #[test]
    fn a_file_name_names_a_chunk_only_when_its_id_is_valid() {
        assert_eq!(
            super::chunk_id_of_file_name(&format!("{CHUNK_A}.inkb")),
            Some(CHUNK_A)
        );
        assert_eq!(
            super::chunk_id_of_file_name(&format!("{CHUNK_A}.txt")),
            None
        );
        assert_eq!(super::chunk_id_of_file_name(".inkb"), None);
        assert_eq!(super::chunk_id_of_file_name("not-a-chunk.inkb"), None);
        assert_eq!(super::chunk_id_of_file_name("page-3.inkb"), Some("page-3"));
    }

    #[test]
    fn a_chunk_blob_key_sits_under_the_user_prefix_beside_the_vault_assets() {
        assert_eq!(
            ink_chunk_blob_key("user-1", "01JNOTE", CHUNK_A),
            Ok(format!("user-1/01JNOTE/ink/{CHUNK_A}.inkb"))
        );
        assert!(matches!(
            ink_chunk_blob_key("user-1", "../escape", CHUNK_A),
            Err(e) if e.contains("unusable note id")
        ));
        assert!(matches!(
            ink_chunk_blob_key("user-1", "01JNOTE", "../../etc/passwd"),
            Err(e) if e.contains("unusable chunk id")
        ));
    }

    #[test]
    fn chunks_are_stored_in_the_vault_bucket_as_octet_streams() {
        assert_eq!(
            ink_chunk_blob_spec(),
            InkChunkBlobSpec {
                bucket: "vault-assets",
                content_type: "application/octet-stream",
            }
        );
    }

    // it: "the folder store writes under <note>.ink/ and lists only chunks"
    #[test]
    fn a_listing_keeps_only_chunk_files_and_sorts_them() {
        let later = "01JABC0DEF0GH0JK0MN0PQ0RSZ";
        let paths = vec![
            format!("notes/a.ink/{later}.inkb"),
            "notes/a.ink/thumb.png".to_owned(),
            format!("notes/a.ink/{CHUNK_A}.inkb"),
            "notes/a.ink/notes.inkb".to_owned(),
            "notes/a.ink/page-10.inkb".to_owned(),
            "notes/a.ink/page-2.inkb".to_owned(),
        ];
        assert_eq!(
            ink_chunk_ids_in_listing(&paths),
            vec![
                "page-2".to_owned(),
                "page-10".to_owned(),
                CHUNK_A.to_owned(),
                later.to_owned()
            ]
        );
        assert!(ink_chunk_ids_in_listing(&[]).is_empty());
    }
}
