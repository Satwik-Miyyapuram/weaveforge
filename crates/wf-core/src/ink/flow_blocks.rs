//! A flowing note's text split into its top-level markdown blocks, the units
//! ink anchors to (`flow.rs`): a paragraph, heading, list item, quote, fenced
//! code block or table. Blank lines separate blocks; a fenced block keeps its
//! blank lines. Plan: `docs/plans/current/ink-flowing-a4.md` §3.1.

use crate::paste::markdown_ranges::{CodeFence, closes_fence, fence_of};

/// What the block being gathered is, which decides where it ends.
enum Open {
    /// Paragraph, table or list item: runs until a blank line or a new block.
    Prose,
    /// Only `>` lines continue it.
    Quote,
    /// Runs until its closing fence, blank lines included.
    Fence(CodeFence),
}

/// The line after up to three spaces of indent, or `None` when indented further.
fn unindented(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(' ');
    (line.len() - rest.len() <= 3).then_some(rest)
}

/// Whether `rest` (marker onward) is followed by a space, a tab or nothing.
fn ends_marker(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with([' ', '\t'])
}

fn is_heading(line: &str) -> bool {
    unindented(line).is_some_and(|rest| {
        let hashes = rest.len() - rest.trim_start_matches('#').len();
        (1..=6).contains(&hashes) && ends_marker(&rest[hashes..])
    })
}

fn is_list_item(line: &str) -> bool {
    unindented(line).is_some_and(|rest| {
        if let Some(after) = rest.strip_prefix(['-', '*', '+']) {
            return !after.is_empty() && ends_marker(after);
        }
        let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        (1..=9).contains(&digits)
            && rest[digits..]
                .strip_prefix(['.', ')'])
                .is_some_and(|after| !after.is_empty() && ends_marker(after))
    })
}

fn is_quote(line: &str) -> bool {
    unindented(line).is_some_and(|rest| rest.starts_with('>'))
}

/// The note's blocks in order, each without its trailing newline.
#[must_use]
pub fn markdown_blocks(text: &str) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut lines: Vec<&str> = Vec::new();
    let mut open: Option<Open> = None;
    let mut flush = |lines: &mut Vec<&str>, open: &mut Option<Open>| {
        if !lines.is_empty() {
            blocks.push(lines.join("\n"));
            lines.clear();
        }
        *open = None;
    };
    for raw in text.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if let Some(Open::Fence(fence)) = &open {
            let closed = closes_fence(line, fence);
            lines.push(line);
            if closed {
                flush(&mut lines, &mut open);
            }
            continue;
        }
        if line.trim().is_empty() {
            flush(&mut lines, &mut open);
        } else if let Some(fence) = fence_of(line) {
            flush(&mut lines, &mut open);
            lines.push(line);
            open = Some(Open::Fence(fence));
        } else if is_heading(line) {
            flush(&mut lines, &mut open);
            lines.push(line);
            flush(&mut lines, &mut open);
        } else if is_list_item(line) {
            flush(&mut lines, &mut open);
            lines.push(line);
            open = Some(Open::Prose);
        } else if is_quote(line) {
            if !matches!(open, Some(Open::Quote)) {
                flush(&mut lines, &mut open);
            }
            lines.push(line);
            open = Some(Open::Quote);
        } else {
            if matches!(open, Some(Open::Quote)) {
                flush(&mut lines, &mut open);
            }
            lines.push(line);
            open = Some(Open::Prose);
        }
    }
    flush(&mut lines, &mut open);
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocks(text: &str) -> Vec<String> {
        markdown_blocks(text)
    }

    #[test]
    fn empty_text_has_no_blocks() {
        assert!(blocks("").is_empty());
        assert!(blocks("\n\n  \n").is_empty());
    }

    #[test]
    fn blank_lines_separate_paragraphs() {
        assert_eq!(blocks("one\ntwo\n\n\nthree\n"), vec!["one\ntwo", "three"]);
    }

    #[test]
    fn a_heading_is_its_own_block() {
        assert_eq!(
            blocks("# Title\nbody\n## Sub\nmore"),
            vec!["# Title", "body", "## Sub", "more"]
        );
        // Not a heading: no space, or seven hashes.
        assert_eq!(blocks("#tag\n####### x"), vec!["#tag\n####### x"]);
    }

    #[test]
    fn each_list_item_is_a_block_with_its_continuation() {
        assert_eq!(
            blocks("intro\n- a\n  more a\n* b\n1. c\n2) d\nlazy d"),
            vec!["intro", "- a\n  more a", "* b", "1. c", "2) d\nlazy d"]
        );
    }

    #[test]
    fn a_quote_is_one_block() {
        assert_eq!(blocks("> a\n> b\nafter"), vec!["> a\n> b", "after"]);
    }

    #[test]
    fn a_fenced_block_keeps_its_blank_lines_and_headings() {
        assert_eq!(
            blocks("text\n```js\n# not a heading\n\n- not a list\n```\nafter"),
            vec![
                "text",
                "```js\n# not a heading\n\n- not a list\n```",
                "after"
            ]
        );
        // An unclosed fence runs to the end.
        assert_eq!(blocks("~~~\na\n\nb"), vec!["~~~\na\n\nb"]);
    }

    #[test]
    fn a_table_is_one_block() {
        assert_eq!(
            blocks("| a | b |\n| - | - |\n| 1 | 2 |\n\nx"),
            vec!["| a | b |\n| - | - |\n| 1 | 2 |", "x"]
        );
    }

    #[test]
    fn crlf_and_unicode_survive() {
        assert_eq!(blocks("é one\r\n\r\n- ü"), vec!["é one", "- ü"]);
    }
}
