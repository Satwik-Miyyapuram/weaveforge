//! Port of `packages/core/src/workspace/text-diff.ts`: the body line diff, its
//! hunks, per-hunk merges and git-style conflict markers.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::search::js_text::is_js_whitespace;

/// Label on the opening marker this app writes; detection matches it exactly.
pub const MARKER_OURS: &str = "<<<<<<< this app";
/// The separator line between the two copies.
pub const MARKER_SEPARATOR: &str = "=======";
/// Label on the closing marker this app writes; detection matches it exactly.
pub const MARKER_THEIRS: &str = ">>>>>>> the folder";

/// Ceiling on the LCS table; past it the diff is one hunk holding both copies whole.
pub(crate) const MAX_DIFF_CELLS: usize = 4_000_000;

/// Which side a diff line belongs to, or whether both sides agree on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum DiffOp {
    /// Present on both sides at this point.
    Same,
    /// Only in ours.
    Ours,
    /// Only in theirs.
    Theirs,
}

/// One line of the interleaved view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DiffLine {
    /// Which side the line belongs to.
    pub op: DiffOp,
    /// The line text, without its newline.
    pub text: String,
}

/// A run of disagreeing lines; either side may be empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DiffHunk {
    /// Position of the hunk among the hunks, from zero.
    #[cfg_attr(feature = "specta", specta(type = u32))]
    pub index: usize,
    /// Ours lines in this run, in order.
    pub ours: Vec<String>,
    /// Theirs lines in this run, in order.
    pub theirs: Vec<String>,
}

/// The interleaved lines and the hunks grouped from them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BodyDiff {
    /// Every line, agreed and disagreeing, in order.
    pub lines: Vec<DiffLine>,
    /// The runs of disagreeing lines.
    pub hunks: Vec<DiffHunk>,
}

/// What a hunk may be resolved to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum HunkPick {
    /// Keep ours.
    Ours,
    /// Take theirs.
    Theirs,
    /// Ours, then theirs.
    Both,
}

/// Normalises line endings to `\n` and splits; `""` is one empty line, as in JS.
pub(crate) fn split_lines(text: &str) -> Vec<String> {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(str::to_owned)
        .collect()
}

fn line(op: DiffOp, text: &str) -> DiffLine {
    DiffLine {
        op,
        text: text.to_owned(),
    }
}

/// Suffix LCS lengths as a flat `(n + 1) x (m + 1)` table, so out-of-range reads are 0.
pub(crate) struct Lcs {
    cols: usize,
    cells: Vec<u32>,
}

impl Lcs {
    pub(crate) fn at(&self, i: usize, j: usize) -> u32 {
        self.cells.get(i * self.cols + j).copied().unwrap_or(0)
    }

    fn set(&mut self, i: usize, j: usize, value: u32) {
        if let Some(cell) = self.cells.get_mut(i * self.cols + j) {
            *cell = value;
        }
    }
}

pub(crate) fn lcs_table(ours: &[String], theirs: &[String]) -> Lcs {
    let (n, m) = (ours.len(), theirs.len());
    let cols = m + 1;
    let mut table = Lcs {
        cols,
        cells: vec![0; (n + 1) * cols],
    };
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let value = match (ours.get(i), theirs.get(j)) {
                (Some(a), Some(b)) if a == b => table.at(i + 1, j + 1) + 1,
                _ => table.at(i + 1, j).max(table.at(i, j + 1)),
            };
            table.set(i, j, value);
        }
    }
    table
}

/// Counts matching leading and trailing lines so unchanged affixes skip the LCS table.
pub(crate) fn common_affixes(ours: &[String], theirs: &[String]) -> (usize, usize) {
    let min_len = ours.len().min(theirs.len());
    let prefix = ours
        .iter()
        .zip(theirs.iter())
        .take(min_len)
        .take_while(|(a, b)| a == b)
        .count();
    let remaining = min_len - prefix;
    let suffix = ours[prefix..]
        .iter()
        .rev()
        .zip(theirs[prefix..].iter().rev())
        .take(remaining)
        .take_while(|(a, b)| a == b)
        .count();
    (prefix, suffix)
}

/// The interleaved line view, with no hunk grouping.
fn diff_lines(ours_text: &str, theirs_text: &str) -> Vec<DiffLine> {
    let ours = split_lines(ours_text);
    let theirs = split_lines(theirs_text);

    let (prefix, suffix) = common_affixes(&ours, &theirs);
    let ours_mid = &ours[prefix..ours.len() - suffix];
    let theirs_mid = &theirs[prefix..theirs.len() - suffix];

    // Past the ceiling no clever answer is worth the memory: one run holding both copies.
    if ours_mid.len().saturating_mul(theirs_mid.len()) > MAX_DIFF_CELLS {
        let mut out = Vec::with_capacity(ours.len() + theirs.len() - prefix - suffix);
        out.extend(ours[..prefix].iter().map(|t| line(DiffOp::Same, t)));
        out.extend(ours_mid.iter().map(|t| line(DiffOp::Ours, t)));
        out.extend(theirs_mid.iter().map(|t| line(DiffOp::Theirs, t)));
        out.extend(
            ours[ours.len() - suffix..]
                .iter()
                .map(|t| line(DiffOp::Same, t)),
        );
        return out;
    }

    let mut out = Vec::with_capacity(ours.len() + theirs.len() - prefix - suffix);
    out.extend(ours[..prefix].iter().map(|t| line(DiffOp::Same, t)));

    if !ours_mid.is_empty() || !theirs_mid.is_empty() {
        let table = lcs_table(ours_mid, theirs_mid);
        let (mut i, mut j) = (0, 0);
        while let (Some(a), Some(b)) = (ours_mid.get(i), theirs_mid.get(j)) {
            if a == b {
                out.push(line(DiffOp::Same, a));
                i += 1;
                j += 1;
            } else if table.at(i + 1, j) >= table.at(i, j + 1) {
                out.push(line(DiffOp::Ours, a));
                i += 1;
            } else {
                out.push(line(DiffOp::Theirs, b));
                j += 1;
            }
        }
        out.extend(ours_mid.iter().skip(i).map(|t| line(DiffOp::Ours, t)));
        out.extend(theirs_mid.iter().skip(j).map(|t| line(DiffOp::Theirs, t)));
    }

    out.extend(
        ours[ours.len() - suffix..]
            .iter()
            .map(|t| line(DiffOp::Same, t)),
    );
    out
}

fn agreed(line: &DiffLine) -> bool {
    line.op == DiffOp::Same
}

fn side_texts(run: &[DiffLine], op: DiffOp) -> Vec<String> {
    run.iter()
        .filter(|l| l.op == op)
        .map(|l| l.text.clone())
        .collect()
}

/// The interleaved lines, grouped into the runs a person chooses between.
#[must_use]
pub fn diff_body(ours_text: &str, theirs_text: &str) -> BodyDiff {
    let lines = diff_lines(ours_text, theirs_text);
    let mut hunks: Vec<DiffHunk> = Vec::new();
    let mut open = false;

    for line in &lines {
        if agreed(line) {
            open = false;
            continue;
        }
        if !open {
            hunks.push(DiffHunk {
                index: hunks.len(),
                ours: Vec::new(),
                theirs: Vec::new(),
            });
            open = true;
        }
        if let Some(hunk) = hunks.last_mut() {
            let side = if line.op == DiffOp::Ours {
                &mut hunk.ours
            } else {
                &mut hunk.theirs
            };
            side.push(line.text.clone());
        }
    }

    BodyDiff { lines, hunks }
}

fn resolve(run: &[DiffLine], pick: HunkPick) -> Vec<String> {
    match pick {
        HunkPick::Ours => side_texts(run, DiffOp::Ours),
        HunkPick::Theirs => side_texts(run, DiffOp::Theirs),
        HunkPick::Both => {
            let mut texts = side_texts(run, DiffOp::Ours);
            texts.extend(side_texts(run, DiffOp::Theirs));
            texts
        }
    }
}

/// Compose the body from a choice per hunk; an unchosen hunk keeps ours, so an
/// unsettled difference never writes a guess.
#[must_use]
pub fn merge_hunks(
    ours_text: &str,
    theirs_text: &str,
    picks: &BTreeMap<usize, HunkPick>,
) -> String {
    let lines = diff_lines(ours_text, theirs_text);
    let mut out: Vec<String> = Vec::new();
    let mut index: usize = 0;

    for run in lines.chunk_by(|a, b| agreed(a) == agreed(b)) {
        if run.first().is_some_and(agreed) {
            out.extend(run.iter().map(|l| l.text.clone()));
        } else {
            let pick = picks.get(&index).copied().unwrap_or(HunkPick::Ours);
            out.extend(resolve(run, pick));
            index += 1;
        }
    }

    out.join("\n")
}

/// Write git-style conflict markers around the disagreeing hunks only, leaving
/// agreed lines as clean context. If nothing agrees, the markers wrap everything.
#[must_use]
pub fn write_conflict_markers(ours_text: &str, theirs_text: &str) -> String {
    let lines = diff_lines(ours_text, theirs_text);
    if lines.is_empty() {
        return String::new();
    }
    if lines.iter().all(agreed) {
        return ours_text.to_owned();
    }

    let mut out: Vec<String> = Vec::new();
    for run in lines.chunk_by(|a, b| agreed(a) == agreed(b)) {
        if run.first().is_some_and(agreed) {
            out.extend(run.iter().map(|l| l.text.clone()));
            continue;
        }
        out.push(MARKER_OURS.to_owned());
        out.extend(side_texts(run, DiffOp::Ours));
        out.push(MARKER_SEPARATOR.to_owned());
        out.extend(side_texts(run, DiffOp::Theirs));
        out.push(MARKER_THEIRS.to_owned());
    }

    out.join("\n")
}

/// Seven `ch` in a row, then whitespace or the end of the line.
fn marker_run(line: &str, ch: char) -> bool {
    let mut rest = line.chars();
    for _ in 0..7 {
        if rest.next() != Some(ch) {
            return false;
        }
    }
    rest.next().is_none_or(is_js_whitespace)
}

/// Zero-alloc line iterator matching `split_lines` (`\r\n`, `\r`, `\n`).
fn iter_lines(mut s: &str) -> impl Iterator<Item = &str> {
    let mut done = false;
    std::iter::from_fn(move || {
        if done {
            return None;
        }
        if let Some(pos) = s.find(['\n', '\r']) {
            let line = &s[..pos];
            let bytes = s.as_bytes();
            let advance = if bytes[pos] == b'\r' && bytes.get(pos + 1) == Some(&b'\n') {
                pos + 2
            } else {
                pos + 1
            };
            s = &s[advance..];
            Some(line)
        } else {
            done = true;
            Some(s)
        }
    })
}

/// Whether the text still holds conflict markers, this app's or git's standard ones.
/// A bare `=======` is a markdown setext heading, so it is not matched alone.
#[must_use]
pub fn has_conflict_markers(text: &str) -> bool {
    let mut opened = false;
    for line in iter_lines(text) {
        if !opened {
            if line.starts_with(MARKER_OURS) || marker_run(line, '<') {
                opened = true;
            }
        } else if line.starts_with(MARKER_THEIRS) || marker_run(line, '>') {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_line_edit_in_large_file_diffs_cleanly() {
        let mut ours_lines: Vec<String> = (0..2_500).map(|i| format!("line {i}")).collect();
        let mut theirs_lines = ours_lines.clone();
        theirs_lines[1_250] = "line 1250 edited".to_owned();
        ours_lines[1_250] = "line 1250 original".to_owned();

        let diff = diff_body(&ours_lines.join("\n"), &theirs_lines.join("\n"));
        assert_eq!(diff.hunks.len(), 1);
        assert_eq!(diff.hunks[0].ours, vec!["line 1250 original"]);
        assert_eq!(diff.hunks[0].theirs, vec!["line 1250 edited"]);
        assert_eq!(diff.lines.len(), 2_501);
    }

    #[test]
    fn has_conflict_markers_handles_crlf_and_cr() {
        assert!(has_conflict_markers(
            "a\r\n<<<<<<< this app\r\nx\r\n=======\r\ny\r\n>>>>>>> the folder\r\n"
        ));
        assert!(has_conflict_markers("<<<<<<<\rx\r=======\ry\r>>>>>>>"));
        assert!(!has_conflict_markers("a\r\n=======\r\nb"));
        assert!(!has_conflict_markers(">>>>>>>\n<<<<<<<"));
    }
}
