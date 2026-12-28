//! Integration tests for `wf_store::bases`: round trip, on-disk persistence, replace and remove.

#[cfg(test)]
mod common;

use common::TempDir;
use wf_core::sync::frontmatter::canonical_digest;
use wf_store::bases::BaseStore;

#[test]
fn base_store_round_trip() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let digest = store
        .set("item-1", "a\r\nb", Some(&[1u8, 2, 3][..]))
        .unwrap();
    let base = store.get("item-1").unwrap().unwrap();
    assert_eq!(base.text, "a\nb");
    assert_eq!(base.digest, digest);
    assert_eq!(digest, canonical_digest("a\nb"));
    assert_eq!(base.yjs_state, Some(vec![1, 2, 3]));
}

#[test]
fn base_store_persists_on_disk() {
    let dir = TempDir::new();
    {
        let store = BaseStore::open(dir.path()).unwrap();
        let _ = store.set("item-1", "hello", None).unwrap();
    }
    let store = BaseStore::open(dir.path()).unwrap();
    let base = store.get("item-1").unwrap().unwrap();
    assert_eq!(base.text, "hello");
    assert_eq!(base.yjs_state, None);
}

#[test]
fn base_store_writes_json_files_under_local_bases() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let _ = store.set("item-1", "hello", Some(&[4u8][..])).unwrap();
    let bases_dir = dir.path().join(".weaveforge/local/bases");
    let json_count = std::fs::read_dir(&bases_dir)
        .unwrap()
        .filter(|entry| {
            entry
                .as_ref()
                .unwrap()
                .path()
                .extension()
                .is_some_and(|ext| ext == "json")
        })
        .count();
    assert_eq!(json_count, 1);
    let reopened = BaseStore::open(dir.path()).unwrap();
    assert_eq!(
        reopened.get("item-1").unwrap(),
        store.get("item-1").unwrap()
    );
}

#[test]
fn base_store_keeps_yjs_state_when_text_unchanged() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let _ = store.set("item-1", "first", Some(&[7u8][..])).unwrap();
    let _ = store.set("item-1", "first", None).unwrap();
    let base = store.get("item-1").unwrap().unwrap();
    assert_eq!(base.yjs_state, Some(vec![7u8]));
}

#[test]
fn base_store_drops_stale_yjs_state_when_text_changes() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let _ = store.set("item-1", "first", Some(&[7u8][..])).unwrap();
    let _ = store.set("item-1", "second", None).unwrap();
    let base = store.get("item-1").unwrap().unwrap();
    assert_eq!(base.text, "second");
    assert_eq!(base.yjs_state, None);
}

#[test]
fn base_store_removes_yjs_file_when_text_changes_without_state() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let _ = store.set("item-1", "first", Some(&[7u8][..])).unwrap();
    let _ = store.set("item-1", "second", None).unwrap();
    assert_eq!(store.get("item-1").unwrap().unwrap().yjs_state, None);
    let yjs_files = std::fs::read_dir(dir.path().join(".weaveforge/local/bases"))
        .unwrap()
        .filter(|entry| {
            entry
                .as_ref()
                .unwrap()
                .path()
                .extension()
                .is_some_and(|ext| ext == "yjs")
        })
        .count();
    assert_eq!(yjs_files, 0);
}

#[test]
fn base_store_replaces_and_removes() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let _ = store.set("item-1", "first", None).unwrap();
    let _ = store.set("item-1", "second", Some(&[9u8][..])).unwrap();
    assert_eq!(store.get("item-1").unwrap().unwrap().text, "second");
    assert!(store.remove("item-1").unwrap());
    assert!(!store.remove("item-1").unwrap());
    assert_eq!(store.get("item-1").unwrap(), None);
}

#[test]
fn base_store_set_reports_a_failed_write() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    // The folder vanishes under the open store, so the next write must fail.
    std::fs::remove_dir_all(dir.path().join(".weaveforge/local/bases")).unwrap();
    assert!(store.set("item-1", "hello", None).is_err());
}

#[test]
fn base_store_concurrent_sets_of_one_item_all_succeed() {
    let dir = TempDir::new();
    let root = dir.path().to_path_buf();
    let writers: Vec<_> = (0..8)
        .map(|i| {
            let root = root.clone();
            std::thread::spawn(move || {
                let store = BaseStore::open(&root).unwrap();
                for n in 0..25 {
                    let _ = store.set("item-1", &format!("w{i} n{n}"), None).unwrap();
                }
            })
        })
        .collect();
    for writer in writers {
        writer.join().unwrap();
    }
    let store = BaseStore::open(&root).unwrap();
    assert!(store.get("item-1").unwrap().unwrap().text.starts_with('w'));
    let leftovers = std::fs::read_dir(root.join(".weaveforge/local/bases"))
        .unwrap()
        .filter(|e| {
            let name = e.as_ref().unwrap().path().to_string_lossy().into_owned();
            name.ends_with(".wftmp") || name.ends_with(".tmp")
        })
        .count();
    assert_eq!(leftovers, 0);
}

#[test]
fn base_store_set_recovers_from_corrupt_json() {
    let dir = TempDir::new();
    let store = BaseStore::open(dir.path()).unwrap();
    let _ = store
        .set("item-1", "first", Some(&[1u8, 2, 3][..]))
        .unwrap();

    // Corrupt the existing `.json` file on disk.
    let bases_dir = dir.path().join(".weaveforge/local/bases");
    let json_file = std::fs::read_dir(&bases_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().is_some_and(|ext| ext == "json"))
        .unwrap();
    std::fs::write(&json_file, b"{truncated").unwrap();
    assert!(store.get("item-1").is_err());

    // `set` must recover cleanly by overwriting the corrupt `.json` and dropping stale `.yjs`.
    let digest = store.set("item-1", "recovered", None).unwrap();
    let base = store.get("item-1").unwrap().unwrap();
    assert_eq!(base.text, "recovered");
    assert_eq!(base.digest, digest);
    assert_eq!(base.yjs_state, None);
}
