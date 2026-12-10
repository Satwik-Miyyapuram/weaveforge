//! Comment writes (0.9.12): a caller with comment access may change the shared
//! document's `comments` root and nothing else, so the note text stays read only.
//! Within it they add, change and delete only their own comments, as on the server.

use yrs::types::ToJson;
use yrs::updates::decoder::Decode;
use yrs::{Any, ArrayRef, BranchID, Doc, ReadTxn, StateVector, Transact, Update};

/// The root that holds comment threads in a shared document.
pub const COMMENTS_ROOT: &str = "comments";

/// Whether `update`, applied to `doc`, changes nothing outside the comments root
/// and, inside it, only comments by `author` (see `only_own_changes`).
///
/// The update is tried on a copy of `doc`, so a refused update never touches it.
/// An update that waits for missing parts is refused: it would land later, unchecked.
#[must_use]
pub fn touches_only_comments(doc: &Doc, update: &[u8], author: &str) -> bool {
    let Ok(update) = Update::decode_v1(update) else {
        return false;
    };
    let scratch = Doc::new();
    let (roots, state) = {
        let txn = doc.transact();
        let roots: Vec<String> = txn.root_refs().map(|(name, _)| name.to_owned()).collect();
        (
            roots,
            txn.encode_state_as_update_v1(&StateVector::default()),
        )
    };
    // A root of unknown type makes no change events, so give each one a type here.
    for name in &roots {
        if name != COMMENTS_ROOT {
            let _ = scratch.get_or_insert_map(name.as_str());
        }
    }
    let comments = scratch.get_or_insert_array(COMMENTS_ROOT);
    let Ok(base) = Update::decode_v1(&state) else {
        return false;
    };
    if scratch.transact_mut().apply_update(base).is_err() {
        return false;
    }
    let before = entries(&scratch.transact(), &comments);
    let mut txn = scratch.transact_mut();
    if txn.apply_update(update).is_err() {
        return false;
    }
    if txn.store().pending_update().is_some() || txn.store().pending_ds().is_some() {
        return false;
    }
    // A root the update brings in is undeclared, so only `comments` may be new.
    if txn
        .root_refs()
        .any(|(name, _)| name != COMMENTS_ROOT && !roots.iter().any(|known| known == name))
    {
        return false;
    }
    // Commit fills the changed types: each changed type and its parents up to the root.
    txn.commit();
    let only_comments = txn
        .changed_parent_types()
        .iter()
        .all(|branch| match branch.id() {
            BranchID::Root(name) => &*name == COMMENTS_ROOT,
            BranchID::Nested(_) => true,
        });
    only_comments && only_own_changes(&before, &entries(&txn, &comments), author)
}

/// The comments as plain values, one per entry.
fn entries<T: ReadTxn>(txn: &T, comments: &ArrayRef) -> Vec<Any> {
    match comments.to_json(txn) {
        Any::Array(items) => items.to_vec(),
        _ => Vec::new(),
    }
}

fn field<'a>(entry: &'a Any, key: &str) -> Option<&'a str> {
    match entry {
        Any::Map(map) => match map.get(key) {
            Some(Any::String(value)) => Some(value),
            _ => None,
        },
        _ => None,
    }
}

/// Every comment added or changed is by `author`, and every one removed or changed
/// was. Deleting your own thread also takes others' replies to it, as the server's
/// cascade does.
fn only_own_changes(before: &[Any], after: &[Any], author: &str) -> bool {
    let own = |entry: &Any| field(entry, "authorId") == Some(author);
    let mut added: Vec<&Any> = after.iter().collect();
    let mut removed = Vec::new();
    for entry in before {
        match added.iter().position(|kept| *kept == entry) {
            Some(at) => {
                let _kept = added.swap_remove(at);
            }
            None => removed.push(entry),
        }
    }
    let gone = |id: &str| !after.iter().any(|entry| field(entry, "id") == Some(id));
    let deleted_threads: Vec<&str> = removed
        .iter()
        .filter(|entry| own(entry) && field(entry, "parentId").is_none())
        .filter_map(|entry| field(entry, "id"))
        .filter(|id| gone(id))
        .collect();
    added.iter().all(|entry| own(entry))
        && removed.iter().all(|entry| {
            own(entry)
                || field(entry, "parentId").is_some_and(|parent| deleted_threads.contains(&parent))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use yrs::{Array, GetString, Map, MapPrelim, Text};

    fn note(text: &str) -> Doc {
        let doc = Doc::new();
        let body = doc.get_or_insert_text("body");
        body.insert(&mut doc.transact_mut(), 0, text);
        doc
    }

    /// A copy of `doc` (a separate client), so its edits are updates on top of `doc`.
    fn fork(doc: &Doc) -> Doc {
        let copy = Doc::new();
        let state = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        copy.transact_mut()
            .apply_update(Update::decode_v1(&state).unwrap())
            .unwrap();
        copy
    }

    /// What `edit` did to `copy`, as one update relative to `base`.
    fn diff(base: &Doc, copy: &Doc) -> Vec<u8> {
        let sv = base.transact().state_vector();
        copy.transact().encode_diff_v1(&sv)
    }

    const ME: &str = "me";
    const OTHER: &str = "other";

    fn add_comment(doc: &Doc, body: &str) {
        add_comment_by(doc, ME, body, None);
    }

    /// Adds a comment by `author`, with id `body`, answering `parent` when given.
    fn add_comment_by(doc: &Doc, author: &str, body: &str, parent: Option<&str>) {
        let comments = doc.get_or_insert_array(COMMENTS_ROOT);
        let mut txn = doc.transact_mut();
        let thread = comments.push_back(&mut txn, MapPrelim::default());
        let _ = thread.insert(&mut txn, "id", body);
        let _ = thread.insert(&mut txn, "authorId", author);
        let _ = thread.insert(&mut txn, "body", body);
        if let Some(parent) = parent {
            let _ = thread.insert(&mut txn, "parentId", parent);
        }
    }

    /// Index of the comment with id `id`.
    fn index_of(doc: &Doc, id: &str) -> u32 {
        let comments = doc.get_or_insert_array(COMMENTS_ROOT);
        let txn = doc.transact();
        (0..comments.len(&txn))
            .find(|&at| match comments.get(&txn, at) {
                Some(yrs::Out::YMap(entry)) => {
                    entry.get(&txn, "id").map(|v| v.to_string(&txn)).as_deref() == Some(id)
                }
                _ => false,
            })
            .expect("comment")
    }

    fn delete_comment(doc: &Doc, id: &str) {
        let at = index_of(doc, id);
        let comments = doc.get_or_insert_array(COMMENTS_ROOT);
        comments.remove(&mut doc.transact_mut(), at);
    }

    fn set_field(doc: &Doc, id: &str, key: &str, value: &str) {
        let at = index_of(doc, id);
        let comments = doc.get_or_insert_array(COMMENTS_ROOT);
        let mut txn = doc.transact_mut();
        let Some(yrs::Out::YMap(entry)) = comments.get(&txn, at) else {
            panic!("entry");
        };
        let _ = entry.insert(&mut txn, key, value);
    }

    /// Whether `ME`, with comment access, may send what `edit` does to a copy of `doc`.
    fn allowed(doc: &Doc, edit: impl FnOnce(&Doc)) -> bool {
        let copy = fork(doc);
        edit(&copy);
        touches_only_comments(doc, &diff(doc, &copy), ME)
    }

    #[test]
    fn deleting_someone_elses_thread_is_refused() {
        let doc = note("hello");
        add_comment_by(&doc, OTHER, "theirs", None);
        assert!(!allowed(&doc, |c| delete_comment(c, "theirs")));
    }

    #[test]
    fn deleting_someone_elses_reply_in_my_thread_is_refused() {
        let doc = note("hello");
        add_comment_by(&doc, ME, "mine", None);
        add_comment_by(&doc, OTHER, "reply", Some("mine"));
        assert!(!allowed(&doc, |c| delete_comment(c, "reply")));
    }

    #[test]
    fn deleting_my_thread_takes_its_replies_with_it() {
        let doc = note("hello");
        add_comment_by(&doc, ME, "mine", None);
        add_comment_by(&doc, OTHER, "reply", Some("mine"));
        assert!(allowed(&doc, |c| {
            delete_comment(c, "reply");
            delete_comment(c, "mine");
        }));
    }

    #[test]
    fn deleting_my_own_reply_is_allowed() {
        let doc = note("hello");
        add_comment_by(&doc, OTHER, "theirs", None);
        add_comment_by(&doc, ME, "reply", Some("theirs"));
        assert!(allowed(&doc, |c| delete_comment(c, "reply")));
    }

    #[test]
    fn editing_or_resolving_someone_elses_comment_is_refused() {
        let doc = note("hello");
        add_comment_by(&doc, OTHER, "theirs", None);
        assert!(!allowed(&doc, |c| set_field(
            c, "theirs", "body", "changed"
        )));
        assert!(!allowed(&doc, |c| set_field(
            c,
            "theirs",
            "resolvedAt",
            "2026-12-07"
        )));
    }

    #[test]
    fn a_comment_in_someone_elses_name_is_refused() {
        let doc = note("hello");
        assert!(!allowed(&doc, |c| add_comment_by(c, OTHER, "forged", None)));
        add_comment_by(&doc, ME, "mine", None);
        assert!(!allowed(&doc, |c| set_field(c, "mine", "authorId", OTHER)));
    }

    #[test]
    fn a_new_comment_thread_is_allowed() {
        let doc = note("hello");
        let copy = fork(&doc);
        add_comment(&copy, "nice");
        assert!(touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn a_reply_inside_an_existing_thread_is_allowed() {
        let doc = note("hello");
        add_comment(&doc, "first");
        let copy = fork(&doc);
        {
            let comments = copy.get_or_insert_array(COMMENTS_ROOT);
            let mut txn = copy.transact_mut();
            let Some(yrs::Out::YMap(thread)) = comments.get(&txn, 0) else {
                panic!("thread");
            };
            let _ = thread.insert(&mut txn, "resolved", true);
        }
        assert!(touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn an_edit_to_the_note_text_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        body.insert(&mut copy.transact_mut(), 5, " world");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn deleting_note_text_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        body.remove_range(&mut copy.transact_mut(), 0, 2);
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn formatting_the_note_text_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        let attrs = yrs::types::Attrs::from([("bold".into(), true.into())]);
        body.format(&mut copy.transact_mut(), 0, 2, attrs);
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn a_comment_bundled_with_a_text_edit_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        add_comment(&copy, "nice");
        let body = copy.get_or_insert_text("body");
        body.insert(&mut copy.transact_mut(), 0, "x");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn a_new_root_other_than_comments_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let saves = copy.get_or_insert_map("saves");
        let _ = saves.insert(&mut copy.transact_mut(), "k", "v");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy), ME));
    }

    #[test]
    fn an_update_missing_its_parts_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        add_comment(&copy, "one");
        let first = diff(&doc, &copy);
        let mid = fork(&copy);
        add_comment(&mid, "two");
        // Only the second comment, without the first it builds on.
        let second = diff(&copy, &mid);
        assert!(touches_only_comments(&doc, &first, ME));
        assert!(!touches_only_comments(&doc, &second, ME));
    }

    #[test]
    fn garbage_is_refused_and_the_doc_is_untouched() {
        let doc = note("hello");
        assert!(!touches_only_comments(&doc, &[0xff, 0x01, 0x02], ME));
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        body.insert(&mut copy.transact_mut(), 0, "x");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy), ME));
        let txn = doc.transact();
        assert_eq!(txn.get_text("body").unwrap().get_string(&txn), "hello");
    }
}
