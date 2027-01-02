//! Three-way line merge of a note body (diff3): two copies edited from one base.
//!
//! A run of lines only one side changed takes that side; a run both sides
//! changed the same way takes it once; a run both changed differently is a
//! conflict, and the caller keeps both copies rather than picking one. Lines
//! are compared whole, after `\r\n` and `\r` are read as `\n`, so the merged
//! text always uses `\n`.

use super::text_diff::{MAX_DIFF_CELLS, common_affixes, lcs_table, split_lines};

/// What merging two edits of one base gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TextMerge {
    /// Every change fitted together; this is the merged text.
    Clean(String),
    /// Both sides changed the same lines differently (or the texts were too
    /// large to compare); nothing was merged.
    Conflict,
}

/// For each line of `base`, the line of `side` it was kept as, if any.
fn kept_lines(base: &[String], side: &[String]) -> Vec<Option<usize>> {
    let (prefix, suffix) = common_affixes(base, side);
    let mut kept = vec![None; base.len()];
    for (i, slot) in kept.iter_mut().take(prefix).enumerate() {
        *slot = Some(i);
    }
    let base_mid = &base[prefix..base.len() - suffix];
    let side_mid = &side[prefix..side.len() - suffix];
    if !base_mid.is_empty() && !side_mid.is_empty() {
        let table = lcs_table(base_mid, side_mid);
        let (mut i, mut j) = (0, 0);
        while let (Some(a), Some(b)) = (base_mid.get(i), side_mid.get(j)) {
            if a == b {
                if let Some(slot) = kept.get_mut(prefix + i) {
                    *slot = Some(prefix + j);
                }
                i += 1;
                j += 1;
            } else if table.at(i + 1, j) >= table.at(i, j + 1) {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    let base_tail = base.len() - suffix;
    let side_tail = side.len() - suffix;
    for k in 0..suffix {
        kept[base_tail + k] = Some(side_tail + k);
    }
    kept
}

fn slice(lines: &[String], from: usize, to: usize) -> &[String] {
    lines.get(from..to).unwrap_or(&[])
}

fn too_big(base: &[String], side: &[String]) -> bool {
    base.len().saturating_mul(side.len()) > MAX_DIFF_CELLS
}

/// True when base line `bk` is the end of the text: past the last line, or
/// the empty line a trailing newline leaves.
fn at_tail(base: &[String], bk: usize) -> bool {
    bk == base.len() || (bk + 1 == base.len() && base.get(bk).is_some_and(String::is_empty))
}

/// Both sides appended at the end: keep both, without repeating a shared start.
fn append_both(out: &mut Vec<String>, mine: &[String], theirs: &[String]) {
    if theirs.starts_with(mine) {
        out.extend_from_slice(theirs);
    } else if mine.starts_with(theirs) {
        out.extend_from_slice(mine);
    } else {
        out.extend_from_slice(mine);
        out.extend_from_slice(theirs);
    }
}

/// Merges `mine` and `theirs`, both edited from `base`. Lines both sides
/// appended at the end are kept, mine first, rather than called a conflict.
#[must_use]
pub fn merge_text(base: &str, mine: &str, theirs: &str) -> TextMerge {
    if mine == theirs || base == theirs {
        return TextMerge::Clean(mine.to_owned());
    }
    if base == mine {
        return TextMerge::Clean(theirs.to_owned());
    }
    // With no conflict block there is nothing to pick, so it resolves.
    resolve_blocks(&merge_blocks(base, mine, theirs), &[])
        .map_or(TextMerge::Conflict, TextMerge::Clean)
}

/// One stretch of a three-way merge: lines both copies agree on, or a place
/// where they changed the same lines differently.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum MergeBlock {
    /// Lines both copies agree on.
    Same {
        /// The agreed lines.
        lines: Vec<String>,
    },
    /// Lines both copies changed, differently.
    Conflict {
        /// This copy's lines.
        mine: Vec<String>,
        /// The other copy's lines.
        theirs: Vec<String>,
    },
}

/// Which copy a conflict keeps: mine, theirs, or both (mine first).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum MergePick {
    /// This copy's lines.
    Mine,
    /// The other copy's lines.
    Theirs,
    /// This copy's lines, then the other's.
    Both,
}

fn push_same(out: &mut Vec<MergeBlock>, run: &[String]) {
    if run.is_empty() {
        return;
    }
    if let Some(MergeBlock::Same { lines }) = out.last_mut() {
        lines.extend_from_slice(run);
    } else {
        out.push(MergeBlock::Same {
            lines: run.to_vec(),
        });
    }
}

/// Merges `mine` and `theirs`, both edited from `base`, into blocks: every
/// change that fits together lands in a `Same` block, and each place both
/// sides changed differently is a `Conflict` the user picks for (see
/// [`resolve_blocks`]). Texts too large to compare are one whole conflict.
#[must_use]
pub fn merge_blocks(base: &str, mine: &str, theirs: &str) -> Vec<MergeBlock> {
    let b = split_lines(base);
    let m = split_lines(mine);
    let t = split_lines(theirs);
    if m == t || b == t {
        return vec![MergeBlock::Same { lines: m }];
    }
    if b == m {
        return vec![MergeBlock::Same { lines: t }];
    }
    if too_big(&b, &m) || too_big(&b, &t) {
        return vec![MergeBlock::Conflict { mine: m, theirs: t }];
    }
    let in_mine = kept_lines(&b, &m);
    let in_theirs = kept_lines(&b, &t);

    let mut out: Vec<MergeBlock> = Vec::new();
    let (mut bi, mut mi, mut ti) = (0, 0, 0);
    loop {
        // The next base line both sides kept, in order: where the copies agree again.
        let anchor = (bi..b.len()).find_map(|k| match (in_mine.get(k), in_theirs.get(k)) {
            (Some(Some(mk)), Some(Some(tk))) if *mk >= mi && *tk >= ti => Some((k, *mk, *tk)),
            _ => None,
        });
        let (bk, mk, tk) = anchor.unwrap_or((b.len(), m.len(), t.len()));
        let base_run = slice(&b, bi, bk);
        let mine_run = slice(&m, mi, mk);
        let theirs_run = slice(&t, ti, tk);
        if mine_run == base_run {
            push_same(&mut out, theirs_run);
        } else if theirs_run == base_run || mine_run == theirs_run {
            push_same(&mut out, mine_run);
        } else if base_run.is_empty() && at_tail(&b, bk) {
            let mut both = Vec::new();
            append_both(&mut both, mine_run, theirs_run);
            push_same(&mut out, &both);
        } else {
            out.push(MergeBlock::Conflict {
                mine: mine_run.to_vec(),
                theirs: theirs_run.to_vec(),
            });
        }
        let Some(line) = b.get(bk) else { break };
        push_same(&mut out, std::slice::from_ref(line));
        (bi, mi, ti) = (bk + 1, mk + 1, tk + 1);
    }
    out
}

/// The text `blocks` give with one pick per conflict, in order; `None` when
/// the number of picks does not match the number of conflicts.
#[must_use]
pub fn resolve_blocks(blocks: &[MergeBlock], picks: &[MergePick]) -> Option<String> {
    let mut picks = picks.iter();
    let mut out: Vec<&str> = Vec::new();
    for block in blocks {
        match block {
            MergeBlock::Same { lines } => out.extend(lines.iter().map(String::as_str)),
            MergeBlock::Conflict { mine, theirs } => {
                let (keep_mine, keep_theirs) = match picks.next()? {
                    MergePick::Mine => (true, false),
                    MergePick::Theirs => (false, true),
                    MergePick::Both => (true, true),
                };
                if keep_mine {
                    out.extend(mine.iter().map(String::as_str));
                }
                if keep_theirs {
                    out.extend(theirs.iter().map(String::as_str));
                }
            }
        }
    }
    if picks.next().is_some() {
        return None;
    }
    Some(out.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::{MergeBlock, MergePick, TextMerge, merge_blocks, merge_text, resolve_blocks};

    fn clean(base: &str, mine: &str, theirs: &str) -> String {
        match merge_text(base, mine, theirs) {
            TextMerge::Clean(text) => text,
            TextMerge::Conflict => panic!("expected a clean merge"),
        }
    }

    #[test]
    fn takes_the_only_side_that_changed() {
        assert_eq!(clean("a\nb", "a\nB", "a\nb"), "a\nB");
        assert_eq!(clean("a\nb", "a\nb", "A\nb"), "A\nb");
    }

    #[test]
    fn identical_edits_are_taken_once() {
        assert_eq!(clean("a\nb", "a\nX\nb", "a\nX\nb"), "a\nX\nb");
    }

    #[test]
    fn edits_to_different_lines_both_land() {
        let base = "one\ntwo\nthree\nfour\nfive";
        let mine = "ONE\ntwo\nthree\nfour\nfive";
        let theirs = "one\ntwo\nthree\nfour\nFIVE";
        assert_eq!(clean(base, mine, theirs), "ONE\ntwo\nthree\nfour\nFIVE");
    }

    #[test]
    fn an_insert_and_a_delete_elsewhere_both_land() {
        let base = "# T\n\npara one\n\npara two\n";
        let mine = "# T\n\npara one\nadded by me\n\npara two\n";
        let theirs = "# T\n\npara one\n\n";
        assert_eq!(
            clean(base, mine, theirs),
            "# T\n\npara one\nadded by me\n\n"
        );
    }

    #[test]
    fn a_delete_on_one_side_and_no_change_on_the_other_deletes() {
        assert_eq!(clean("a\nb\nc", "a\nc", "a\nb\nc"), "a\nc");
    }

    #[test]
    fn both_changing_one_line_differently_conflicts() {
        assert_eq!(
            merge_text("a\nb\nc", "a\nX\nc", "a\nY\nc"),
            TextMerge::Conflict
        );
    }

    #[test]
    fn merge_both_append_is_clean() {
        assert_eq!(clean("a", "a\nmine", "a\ntheirs"), "a\nmine\ntheirs");
        assert_eq!(
            clean("a\n", "a\nmine\n", "a\ntheirs\n"),
            "a\nmine\ntheirs\n"
        );
        assert_eq!(clean("a", "a\nx", "a\nx\ny"), "a\nx\ny");
        assert_eq!(clean("a", "a\nx\ny", "a\nx"), "a\nx\ny");
    }

    #[test]
    fn both_inserting_mid_text_still_conflicts() {
        assert_eq!(
            merge_text("a\nb", "a\nm\nb", "a\nt\nb"),
            TextMerge::Conflict
        );
    }

    #[test]
    fn one_side_editing_a_line_the_other_deleted_conflicts() {
        assert_eq!(
            merge_text("a\nb\nc", "a\nB\nc", "a\nc"),
            TextMerge::Conflict
        );
    }

    #[test]
    fn an_empty_base_with_two_different_bodies_conflicts() {
        assert_eq!(merge_text("", "mine", "theirs"), TextMerge::Conflict);
    }

    #[test]
    fn handles_empty_sides() {
        assert_eq!(clean("a", "", "a"), "");
        assert_eq!(clean("", "", "x"), "x");
    }

    #[test]
    fn reads_crlf_as_lf_when_lines_must_be_compared() {
        assert_eq!(
            clean("a\r\nb\r\nc", "A\r\nb\r\nc", "a\r\nb\r\nC"),
            "A\nb\nC"
        );
    }

    #[test]
    fn repeated_lines_merge_by_position() {
        let base = "x\nx\nx\nx";
        let mine = "x\nM\nx\nx";
        let theirs = "x\nx\nx\nT";
        assert_eq!(clean(base, mine, theirs), "x\nM\nx\nT");
    }

    #[test]
    fn is_symmetric_in_whether_it_conflicts() {
        let cases = [
            ("a\nb\nc", "a\nX\nc", "a\nY\nc"),
            ("a\nb\nc", "A\nb\nc", "a\nb\nC"),
            ("a", "a\nm", "a\nt"),
            ("1\n2\n3\n4", "1\n3\n4", "1\n2\n3\n4\n5"),
        ];
        for (base, mine, theirs) in cases {
            let forward = matches!(merge_text(base, mine, theirs), TextMerge::Conflict);
            let back = matches!(merge_text(base, theirs, mine), TextMerge::Conflict);
            assert_eq!(forward, back, "{base:?} {mine:?} {theirs:?}");
        }
    }

    #[test]
    fn texts_too_large_to_compare_conflict_instead_of_hanging() {
        let base: String = (0..2_100).map(|n| format!("{n}\n")).collect();
        let mine = format!("start\n{base}");
        let theirs = format!("{base}end\n");
        assert_eq!(merge_text(&base, &mine, &theirs), TextMerge::Conflict);
    }

    fn lines(text: &[&str]) -> Vec<String> {
        text.iter().map(|&line| line.to_owned()).collect()
    }

    #[test]
    fn blocks_keep_agreed_lines_and_split_out_each_conflict() {
        assert_eq!(
            merge_blocks("a\nb\nc", "a\nB1\nc", "a\nB2\nc"),
            vec![
                MergeBlock::Same {
                    lines: lines(&["a"])
                },
                MergeBlock::Conflict {
                    mine: lines(&["B1"]),
                    theirs: lines(&["B2"])
                },
                MergeBlock::Same {
                    lines: lines(&["c"])
                },
            ]
        );
    }

    #[test]
    fn a_clean_merge_is_one_same_block() {
        assert_eq!(
            merge_blocks("a\nb\nc", "A\nb\nc", "a\nb\nC"),
            vec![MergeBlock::Same {
                lines: lines(&["A", "b", "C"])
            }]
        );
    }

    #[test]
    fn blocks_and_merge_text_agree() {
        let cases = [
            ("a\nb", "a\nB", "a\nb"),
            ("one\ntwo\nthree", "ONE\ntwo\nthree", "one\ntwo\nTHREE"),
            ("a\nb", "a\nX", "a\nY"),
            ("a\nb\n", "a\nb\nmine\n", "a\nb\ntheirs\n"),
            ("", "x", "y"),
            ("a\nb\nc", "a\nc", "a\nB\nc"),
            ("a\r\nb", "a\r\nB", "A\nb"),
        ];
        for (base, mine, theirs) in cases {
            let blocks = merge_blocks(base, mine, theirs);
            let conflicted = blocks
                .iter()
                .any(|b| matches!(b, MergeBlock::Conflict { .. }));
            match merge_text(base, mine, theirs) {
                TextMerge::Clean(text) => {
                    assert!(!conflicted, "{base:?} {mine:?} {theirs:?}");
                    assert_eq!(
                        resolve_blocks(&blocks, &[]),
                        Some(text),
                        "{base:?} {mine:?} {theirs:?}"
                    );
                }
                TextMerge::Conflict => assert!(conflicted, "{base:?} {mine:?} {theirs:?}"),
            }
        }
    }

    #[test]
    fn each_conflict_resolves_to_mine_theirs_or_both() {
        let blocks = merge_blocks("a\nb\nc\nd\ne", "a\nB1\nc\nD1\ne", "a\nB2\nc\nD2\ne");
        assert_eq!(
            resolve_blocks(&blocks, &[MergePick::Mine, MergePick::Theirs]),
            Some("a\nB1\nc\nD2\ne".to_owned())
        );
        assert_eq!(
            resolve_blocks(&blocks, &[MergePick::Both, MergePick::Mine]),
            Some("a\nB1\nB2\nc\nD1\ne".to_owned())
        );
    }

    #[test]
    fn blocks_and_picks_cross_to_js_as_tagged_objects() {
        let blocks = merge_blocks("a\nb", "a\nB", "a\nC");
        assert_eq!(
            serde_json::to_value(&blocks).unwrap(),
            serde_json::json!([
                { "kind": "same", "lines": ["a"] },
                { "kind": "conflict", "mine": ["B"], "theirs": ["C"] },
            ])
        );
        let picks: Vec<MergePick> =
            serde_json::from_value(serde_json::json!(["mine", "theirs", "both"])).unwrap();
        assert_eq!(picks, [MergePick::Mine, MergePick::Theirs, MergePick::Both]);
    }

    #[test]
    fn resolving_needs_one_pick_per_conflict() {
        let blocks = merge_blocks("a\nb", "a\nX", "a\nY");
        assert_eq!(resolve_blocks(&blocks, &[]), None);
        assert_eq!(
            resolve_blocks(&blocks, &[MergePick::Mine, MergePick::Mine]),
            None
        );
    }

    #[test]
    fn texts_too_large_to_compare_are_one_whole_conflict() {
        let base: String = (0..2_100).map(|n| format!("{n}\n")).collect();
        let mine = format!("start\n{base}");
        let theirs = format!("{base}end\n");
        let blocks = merge_blocks(&base, &mine, &theirs);
        assert_eq!(blocks.len(), 1);
        assert_eq!(resolve_blocks(&blocks, &[MergePick::Theirs]), Some(theirs));
    }
}
