//! Comment writes (0.9.12): a caller with comment access may change the shared
//! document's `comments` root and nothing else, so the note text stays read only.

use yrs::updates::decoder::Decode;
use yrs::{BranchID, Doc, ReadTxn, StateVector, Transact, Update};

/// The root that holds comment threads in a shared document.
pub const COMMENTS_ROOT: &str = "comments";

/// Whether `update`, applied to `doc`, changes nothing outside the comments root.
///
/// The update is tried on a copy of `doc`, so a refused update never touches it.
/// An update that waits for missing parts is refused: it would land later, unchecked.
#[must_use]
pub fn touches_only_comments(doc: &Doc, update: &[u8]) -> bool {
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
        let _ = scratch.get_or_insert_map(name.as_str());
    }
    let Ok(base) = Update::decode_v1(&state) else {
        return false;
    };
    if scratch.transact_mut().apply_update(base).is_err() {
        return false;
    }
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
    txn.changed_parent_types()
        .iter()
        .all(|branch| match branch.id() {
            BranchID::Root(name) => &*name == COMMENTS_ROOT,
            BranchID::Nested(_) => true,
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

    fn add_comment(doc: &Doc, body: &str) {
        let comments = doc.get_or_insert_array(COMMENTS_ROOT);
        let mut txn = doc.transact_mut();
        let thread = comments.push_back(&mut txn, MapPrelim::default());
        let _ = thread.insert(&mut txn, "body", body);
    }

    #[test]
    fn a_new_comment_thread_is_allowed() {
        let doc = note("hello");
        let copy = fork(&doc);
        add_comment(&copy, "nice");
        assert!(touches_only_comments(&doc, &diff(&doc, &copy)));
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
        assert!(touches_only_comments(&doc, &diff(&doc, &copy)));
    }

    #[test]
    fn an_edit_to_the_note_text_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        body.insert(&mut copy.transact_mut(), 5, " world");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy)));
    }

    #[test]
    fn deleting_note_text_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        body.remove_range(&mut copy.transact_mut(), 0, 2);
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy)));
    }

    #[test]
    fn formatting_the_note_text_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        let attrs = yrs::types::Attrs::from([("bold".into(), true.into())]);
        body.format(&mut copy.transact_mut(), 0, 2, attrs);
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy)));
    }

    #[test]
    fn a_comment_bundled_with_a_text_edit_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        add_comment(&copy, "nice");
        let body = copy.get_or_insert_text("body");
        body.insert(&mut copy.transact_mut(), 0, "x");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy)));
    }

    #[test]
    fn a_new_root_other_than_comments_is_refused() {
        let doc = note("hello");
        let copy = fork(&doc);
        let saves = copy.get_or_insert_map("saves");
        let _ = saves.insert(&mut copy.transact_mut(), "k", "v");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy)));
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
        assert!(touches_only_comments(&doc, &first));
        assert!(!touches_only_comments(&doc, &second));
    }

    #[test]
    fn garbage_is_refused_and_the_doc_is_untouched() {
        let doc = note("hello");
        assert!(!touches_only_comments(&doc, &[0xff, 0x01, 0x02]));
        let copy = fork(&doc);
        let body = copy.get_or_insert_text("body");
        body.insert(&mut copy.transact_mut(), 0, "x");
        assert!(!touches_only_comments(&doc, &diff(&doc, &copy)));
        let txn = doc.transact();
        assert_eq!(txn.get_text("body").unwrap().get_string(&txn), "hello");
    }
}
