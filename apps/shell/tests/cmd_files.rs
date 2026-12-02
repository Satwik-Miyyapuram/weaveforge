#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]
//! The pure parts of the files-first commands: replies and the index build.
use crate::common;

use std::fs;

use weaveforge_shell_lib::cmd_files::{
    ChangedFile, FileWriteReply, IndexItem, IndexSlot, build_index, changes_index, indexable,
};
use wf_store::checked_write::WriteOutcome;
use wf_store::vault::Vault;

use common::TempDir;

#[test]
fn write_outcomes_map_to_replies() {
    let written = FileWriteReply::from(WriteOutcome::Written { hash: "h".into() });
    assert_eq!(written.hash.as_deref(), Some("h"));
    assert!(written.changed.is_none());
    let changed = FileWriteReply::from(WriteOutcome::Changed {
        disk_hash: "d".into(),
    });
    assert!(changed.hash.is_none());
    assert_eq!(
        changed.changed,
        Some(ChangedFile {
            disk_hash: "d".into()
        })
    );
}

#[test]
fn only_notes_canvases_and_relation_tables_are_indexed() {
    assert!(indexable("notes/a.md"));
    assert!(indexable("p/board.canvas"));
    assert!(indexable("p/.weaveforge/relations.json"));
    assert!(!indexable("p/paper.pdf"));
    assert!(!indexable("p/a.annotations.json"));
}

/// 0.9.6 perf R2: a watcher batch of PDFs, images or ink keeps the index; anything
/// that may hold a note (or an overflow, or a folder) still drops it.
#[test]
fn only_batches_that_may_touch_notes_drop_the_index() {
    for path in [
        "p/paper.pdf",
        "p/fig.png",
        "p/a.webp",
        "n/a.ink/1.inkb",
        "p/a.annotations.json",
    ] {
        assert!(!changes_index(path), "{path}");
    }
    for path in [
        "notes/a.md",
        "p/board.canvas",
        "p/.weaveforge/relations.json",
        "notes",
        "v1.2 notes",
        "p/data.yaml",
        weaveforge_shell_lib::vault_watcher::OVERFLOW_MARK,
    ] {
        assert!(changes_index(path), "{path}");
    }
}

#[test]
fn the_index_reads_workspace_notes_and_skips_device_files() {
    let dir = TempDir::new();
    let root = dir.path();
    fs::create_dir_all(root.join("p")).unwrap();
    fs::create_dir_all(root.join(".weaveforge/local")).unwrap();
    fs::write(
        root.join("p/a.md"),
        "---\nweaveforge-id: n1\nweaveforge-type: note\ntitle: A\n---\nbody [[n2]]\n",
    )
    .unwrap();
    fs::write(
        root.join(".weaveforge/local/x.md"),
        "---\nweaveforge-id: hidden\nweaveforge-type: note\n---\n",
    )
    .unwrap();
    let store = build_index(&Vault::new(root.to_path_buf()));
    let entry = store.get("n1").map(IndexItem::from).unwrap();
    assert_eq!(entry.path, "p/a.md");
    assert_eq!(entry.links, ["n2"]);
    assert!(store.get("hidden").is_none());
    IndexSlot::default().invalidate();
}

/// A write, delete or rename updates a built index in place instead of
/// dropping it (0.9.6 perf R1).
#[test]
fn file_changes_update_a_built_index_in_place() {
    let dir = TempDir::new();
    let root = dir.path();
    fs::create_dir_all(root.join("p")).unwrap();
    fs::create_dir_all(root.join(".weaveforge/local")).unwrap();
    fs::write(
        root.join("p/a.md"),
        "---\nweaveforge-id: n1\nweaveforge-type: note\n---\nbody\n",
    )
    .unwrap();
    let vault = Vault::new(root.to_path_buf());
    let slot = IndexSlot::default();
    assert_eq!(slot.with(&vault, wf_core::index::store::IndexStore::len), 1);

    fs::write(
        root.join("p/b.md"),
        "---\nweaveforge-id: n2\nweaveforge-type: note\n---\n[[n1]]\n",
    )
    .unwrap();
    slot.refresh(&vault, &["p/b.md"]);
    let path = slot.with(&vault, |store| store.get("n2").map(|e| e.path.clone()));
    assert_eq!(path.as_deref(), Some("p/b.md"));

    fs::rename(root.join("p/b.md"), root.join("p/c.md")).unwrap();
    slot.refresh(&vault, &["p/b.md", "p/c.md"]);
    let path = slot.with(&vault, |store| store.get("n2").map(|e| e.path.clone()));
    assert_eq!(path.as_deref(), Some("p/c.md"));

    fs::remove_file(root.join("p/a.md")).unwrap();
    slot.refresh(&vault, &["p/a.md"]);
    assert!(slot.with(&vault, |store| store.get("n1").is_none()));

    fs::write(
        root.join(".weaveforge/local/x.md"),
        "---\nweaveforge-id: hidden\nweaveforge-type: note\n---\n",
    )
    .unwrap();
    slot.refresh(&vault, &[".weaveforge/local/x.md"]);
    assert!(slot.with(&vault, |store| store.get("hidden").is_none()));
    assert_eq!(slot.with(&vault, wf_core::index::store::IndexStore::len), 1);
}
