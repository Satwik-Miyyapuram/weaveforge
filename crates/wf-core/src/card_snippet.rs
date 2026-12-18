//! Plain-text preview of a markdown body for entity list cards (wf-core `card_snippet`).
//! Ported from `apps/web/src/lib/card-snippet.ts`. Each TS regex step is a hand scanner here,
//! because `regex-lite` has no lookaround and JS `^`/`$` multiline rules differ from it.

use std::borrow::Cow;
use std::sync::LazyLock;

use crate::papers::paper::is_empty_paper_summary;
use crate::search::js_text::{is_js_whitespace, utf16_len};
use crate::vault::template::{RegionKind, Segment, default_source_note_template, parse_regions};

/// Plain-text preview of `body`, markup stripped, cut to `max` UTF-16 units plus `…`.
///
/// Returns an empty string for an empty or placeholder summary.
#[must_use]
pub fn card_snippet(body: &str, max: usize) -> String {
    let body = written_part(body);
    let text = strip_front_matter(&body);
    let text = drop_heading_and_table_lines(text);
    let text = strip_comments(&text);
    let text = strip_complete_images(&text);
    let text = strip_truncated_image(&text);
    let text = unwrap_links(&text);
    let text = markup_runs_to_space(&text);
    let text = collapse_whitespace(&text);
    let text = text.trim_matches(is_js_whitespace);
    if is_empty_paper_summary(Some(text)) {
        return String::new();
    }
    truncate(text, max)
}

/// A templated note as a reader of a shared copy sees it: markers gone, metadata fields
/// with no value dropped, placeholder text dropped, and headings left with nothing under
/// them removed. A note with no or broken markers is kept whole.
#[must_use]
pub fn readable_markdown(body: &str) -> String {
    let Some(segments) = parse_regions(body) else {
        return body.to_owned();
    };
    if !segments.iter().any(|s| matches!(s, Segment::Region { .. })) {
        return body.to_owned();
    }
    let mut out = String::with_capacity(body.len());
    for segment in segments {
        match segment {
            Segment::Text { text } => out.push_str(&text),
            Segment::Region {
                kind: RegionKind::Generated,
                body,
                ..
            } => body
                .split_inclusive('\n')
                .filter(|line| !is_empty_field(line))
                .for_each(|line| out.push_str(line)),
            Segment::Region { body, .. } => {
                if !TEMPLATE_PLACEHOLDERS.iter().any(|p| p == body.trim()) {
                    out.push_str(&body);
                }
            }
        }
    }
    drop_empty_sections(&out)
}

/// `- Year:` with nothing after the colon.
fn is_empty_field(line: &str) -> bool {
    let line = line.trim();
    line.starts_with("- ") && line.ends_with(':')
}

/// `## Heading` level, or `None` for a line that is not an ATX heading.
fn heading_level(line: &str) -> Option<usize> {
    let line = line.trim_start();
    let level = line.bytes().take_while(|&b| b == b'#').count();
    (1..=6)
        .contains(&level)
        .then(|| line[level..].starts_with([' ', '\t']).then_some(level))
        .flatten()
}

/// Sub-headings (level 2+) with no text before the next heading of their level or above,
/// then blank-line runs collapsed to one.
fn drop_empty_sections(text: &str) -> String {
    let mut kept: Vec<&str> = Vec::new();
    for line in text.lines().rev() {
        if let Some(level) = heading_level(line)
            && level > 1
        {
            let next = kept.iter().rev().find(|l| !l.trim().is_empty());
            if next.is_none_or(|l| heading_level(l).is_some_and(|n| n <= level)) {
                continue;
            }
        }
        kept.push(line);
    }
    let mut out = String::with_capacity(text.len());
    let mut blank = true;
    for line in kept.iter().rev() {
        let is_blank = line.trim().is_empty();
        if is_blank && blank {
            continue;
        }
        blank = is_blank;
        out.push_str(line);
        out.push('\n');
    }
    while out.ends_with("\n\n") {
        let _ = out.pop();
    }
    out
}

/// The editable regions' text as the default source-note template leaves it.
static TEMPLATE_PLACEHOLDERS: LazyLock<Vec<String>> = LazyLock::new(|| {
    parse_regions(&default_source_note_template())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|segment| match segment {
            Segment::Region {
                kind: RegionKind::Editable,
                body,
                ..
            } => Some(body.trim().to_owned()),
            _ => None,
        })
        .collect()
});

/// A templated note without what the template wrote: generated regions (title and metadata
/// the card shows already) and editable regions still holding the template's placeholder.
/// A note with no or broken markers is kept whole.
fn written_part(body: &str) -> Cow<'_, str> {
    let Some(segments) = parse_regions(body) else {
        return Cow::Borrowed(body);
    };
    if !segments.iter().any(|s| matches!(s, Segment::Region { .. })) {
        return Cow::Borrowed(body);
    }
    let mut out = String::with_capacity(body.len());
    for segment in segments {
        match segment {
            Segment::Text { text } => out.push_str(&text),
            Segment::Region {
                kind: RegionKind::Generated,
                ..
            } => {}
            Segment::Region { body, .. } => {
                if !TEMPLATE_PLACEHOLDERS.iter().any(|p| p == body.trim()) {
                    out.push_str(&body);
                }
            }
        }
    }
    Cow::Owned(out)
}

/// `^---\r?\n[^]*?\r?\n---[ \t]*(?:\r?\n|$)`: a leading front-matter block, removed whole.
fn strip_front_matter(body: &str) -> &str {
    let bytes = body.as_bytes();
    if !bytes.starts_with(b"---") {
        return body;
    }
    let mut open = 3;
    if bytes.get(open) == Some(&b'\r') {
        open += 1;
    }
    if bytes.get(open) != Some(&b'\n') {
        return body;
    }
    let start = open + 1;
    for (k, &b) in bytes.iter().enumerate().skip(start) {
        if b == b'\n'
            && let Some(end) = closing_fence_end(bytes, k + 1)
        {
            return &body[end..];
        }
    }
    body
}

/// End of a closing `---` fence starting at `dashes`, including its trailing newline.
fn closing_fence_end(bytes: &[u8], dashes: usize) -> Option<usize> {
    if !bytes.get(dashes..)?.starts_with(b"---") {
        return None;
    }
    let mut i = dashes + 3;
    while matches!(bytes.get(i), Some(b' ' | b'\t')) {
        i += 1;
    }
    match bytes.get(i..) {
        None | Some([]) => Some(bytes.len()),
        Some([b'\n', ..]) => Some(i + 1),
        Some([b'\r', b'\n', ..]) => Some(i + 2),
        Some(_) => None,
    }
}

/// `^[ \t]*(?:#{1,6}[ \t].*|\|.*)$` with the `m` flag: heading and table lines become empty.
/// JS line terminators are `\n`, `\r`, U+2028 and U+2029; the terminators themselves stay.
fn drop_heading_and_table_lines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut line_start = 0;
    for (i, ch) in text.char_indices() {
        if is_line_terminator(ch) {
            push_unless_heading_or_table(&mut out, &text[line_start..i]);
            out.push(ch);
            line_start = i + ch.len_utf8();
        }
    }
    push_unless_heading_or_table(&mut out, &text[line_start..]);
    out
}

fn push_unless_heading_or_table(out: &mut String, line: &str) {
    if !is_heading_or_table(line) {
        out.push_str(line);
    }
}

fn is_heading_or_table(line: &str) -> bool {
    let rest = line.trim_start_matches([' ', '\t']);
    if rest.starts_with('|') {
        return true;
    }
    let hashes = rest.bytes().take_while(|&b| b == b'#').count();
    (1..=6).contains(&hashes) && matches!(rest.as_bytes().get(hashes), Some(b' ' | b'\t'))
}

const fn is_line_terminator(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `<!--[^]*?(?:-->|$)`: a comment through its first `-->`, or to the end when unclosed.
fn strip_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 4..];
        match after.find("-->") {
            Some(end) => rest = &after[end + 3..],
            None => return out,
        }
    }
    // A preview cut inside the opener leaves `<!` or `<!-` at the very end: an open comment too.
    out.push_str(
        rest.strip_suffix("<!-")
            .or_else(|| rest.strip_suffix("<!"))
            .unwrap_or(rest),
    );
    out
}

/// `!\[[^\]]*\]\([^)]*\)` (global): complete images are removed.
fn strip_complete_images(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("![") {
        match complete_image_len(&rest[i..]) {
            Some(len) => {
                out.push_str(&rest[..i]);
                rest = &rest[i + len..];
            }
            None => {
                out.push_str(&rest[..i + 2]);
                rest = &rest[i + 2..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Byte length of an image `![alt](src)` at the start of `s`, when it is complete.
fn complete_image_len(s: &str) -> Option<usize> {
    let alt_end = s[2..].find(']')? + 2;
    let after = &s[alt_end + 1..];
    if !after.starts_with('(') {
        return None;
    }
    let close = destination_len(&after[1..])?;
    Some(alt_end + 3 + close)
}

/// Bytes before the `)` that closes a link destination, parentheses inside it
/// balanced as CommonMark reads them: `vault:Untitled (2).note.md/f.webp`.
fn destination_len(s: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (i, c) in s.char_indices() {
        match c {
            '(' => depth += 1,
            ')' if depth == 0 => return Some(i),
            ')' => depth -= 1,
            _ => {}
        }
    }
    None
}

/// `!\[[^\]]*(?:\]\([^)]*)?$` (first match, anchored to the end): an image cut off by the
/// preview's length limit runs to the end of the text.
fn strip_truncated_image(text: &str) -> String {
    let mut from = 0;
    while let Some(off) = text[from..].find("![") {
        let i = from + off;
        if is_truncated_image_tail(&text[i..]) {
            return text[..i].to_string();
        }
        from = i + 2;
    }
    text.to_string()
}

fn is_truncated_image_tail(s: &str) -> bool {
    let alt = &s[2..];
    match alt.find(']') {
        None => true,
        Some(p) => {
            let after = &alt[p + 1..];
            after.starts_with('(') && destination_len(&after[1..]).is_none()
        }
    }
}

/// `\[([^\]]+)\]\([^)]*\)` (global, replaced by `$1`): `[label](url)` becomes `label`.
fn unwrap_links(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('[') {
        match link_parts(&rest[i..]) {
            Some((label_len, total)) => {
                out.push_str(&rest[..i]);
                out.push_str(&rest[i + 1..i + 1 + label_len]);
                rest = &rest[i + total..];
            }
            None => {
                out.push_str(&rest[..=i]);
                rest = &rest[i + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// For a `[label](url)` at the start of `s`: the label's byte length and the whole link's length.
fn link_parts(s: &str) -> Option<(usize, usize)> {
    let label_end = s[1..].find(']')? + 1;
    if label_end == 1 || s.as_bytes().get(label_end + 1) != Some(&b'(') {
        return None;
    }
    let paren = s[label_end + 2..].find(')')? + label_end + 2;
    Some((label_end - 1, paren + 1))
}

/// `[#>*_`~]+` (global, each run to one space): markdown emphasis and heading marks.
fn markup_runs_to_space(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_run = false;
    for ch in text.chars() {
        if matches!(ch, '#' | '>' | '*' | '_' | '`' | '~') {
            if !in_run {
                out.push(' ');
                in_run = true;
            }
        } else {
            in_run = false;
            out.push(ch);
        }
    }
    out
}

/// `\s+` (global, each run to one space), with JS whitespace.
fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_run = false;
    for ch in text.chars() {
        if is_js_whitespace(ch) {
            if !in_run {
                out.push(' ');
                in_run = true;
            }
        } else {
            in_run = false;
            out.push(ch);
        }
    }
    out
}

/// `text.length > max ? text.slice(0, max) + "…" : text`, counting UTF-16 units.
///
/// A character that straddles the budget is dropped rather than split, because a lone
/// surrogate cannot be held in a Rust string. That can leave the preview one unit shorter
/// than the TypeScript version.
fn truncate(text: &str, max: usize) -> String {
    if utf16_len(text) <= max {
        return text.to_string();
    }
    let mut used = 0;
    let mut end = 0;
    for (i, ch) in text.char_indices() {
        let width = ch.len_utf16();
        if used + width > max {
            break;
        }
        used += width;
        end = i + ch.len_utf8();
    }
    format!("{}…", &text[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::papers::paper::NO_SUMMARY;

    #[test]
    fn a_figure_whose_path_has_parentheses_is_dropped_whole() {
        let body = "![figure x=1 y=2 w=3 h=4](vault:notes/Untitled (2).note.md/f.webp)\n\nhello";
        assert_eq!(card_snippet(body, 180), "hello");
        // Cut off by the preview's length limit, it still leaves nothing behind.
        assert_eq!(
            card_snippet("hi ![figure x=1](vault:notes/Untitled (2).no", 180),
            "hi"
        );
    }

    #[test]
    fn empty_or_placeholder_summary_is_blank() {
        assert_eq!(card_snippet("", 180), "");
        assert_eq!(card_snippet(NO_SUMMARY, 180), "");
        assert_eq!(card_snippet(&format!("  **{NO_SUMMARY}**  "), 180), "");
    }

    fn source_note(summary: &str, notes: &str) -> String {
        use crate::vault::template::{RegionKind, wrap_region};
        [
            wrap_region(
                RegionKind::Generated,
                "metadata",
                "# MT Paper\n\n- Authors: \n- Year: \n- Cite key: paper_x\n",
            ),
            "## Summary".to_owned(),
            String::new(),
            wrap_region(RegionKind::Editable, "summary", summary),
            "## Key points".to_owned(),
            String::new(),
            wrap_region(RegionKind::Editable, "key-points", "\n- \n"),
            "## Notes".to_owned(),
            String::new(),
            wrap_region(RegionKind::Editable, "notes", notes),
            String::new(),
        ]
        .join("\n")
    }

    #[test]
    fn untouched_source_note_template_is_blank() {
        let body = source_note(
            "\nWrite a short summary.\n",
            "\nYour notes stay here across re-renders.\n",
        );
        assert_eq!(card_snippet(&body, 180), "");
    }

    #[test]
    fn source_note_shows_only_what_was_written() {
        let body = source_note(
            "\nTransformers beat RNNs.\n",
            "\nYour notes stay here across re-renders.\n",
        );
        assert_eq!(card_snippet(&body, 180), "Transformers beat RNNs.");
        let notes_only = source_note("\nWrite a short summary.\n", "\nRead section 3 again.\n");
        assert_eq!(card_snippet(&notes_only, 180), "Read section 3 again.");
    }

    #[test]
    fn readable_drops_placeholders_empty_fields_and_empty_sections() {
        let body = source_note(
            "\nWrite a short summary.\n",
            "\nYour notes stay here across re-renders.\n",
        );
        let shown = readable_markdown(&body);
        assert_eq!(shown, "# MT Paper\n\n- Cite key: paper_x\n");
    }

    #[test]
    fn readable_keeps_what_was_written_under_its_heading() {
        let body = source_note("\nTransformers beat RNNs.\n", "\nRead section 3 again.\n");
        let shown = readable_markdown(&body);
        assert!(!shown.contains("<!--"), "{shown}");
        assert!(!shown.contains("Authors:"), "{shown}");
        assert!(!shown.contains("## Key points"), "{shown}");
        assert!(
            shown.contains("## Summary\n\nTransformers beat RNNs.\n"),
            "{shown}"
        );
        assert!(
            shown.contains("## Notes\n\nRead section 3 again.\n"),
            "{shown}"
        );
    }

    #[test]
    fn readable_leaves_an_unmarked_note_alone() {
        let body = "# Plain\n\n## Empty\n\n- Year:\n";
        assert_eq!(readable_markdown(body), body);
        let broken = "<!-- wf:editable:summary -->\nHalf deleted";
        assert_eq!(readable_markdown(broken), broken);
    }

    #[test]
    fn broken_markers_keep_the_old_preview() {
        let body = "<!-- wf:editable:summary -->\nHalf deleted";
        assert_eq!(card_snippet(body, 180), "Half deleted");
    }

    #[test]
    fn written_text_is_markup_stripped_and_cut_to_budget() {
        assert_eq!(card_snippet("# Title\n\nSome *body*", 180), "Some body");
        assert_eq!(card_snippet("abcdef", 3), "abc…");
    }

    #[test]
    fn front_matter_headings_and_tables_are_dropped() {
        let body = [
            "---",
            "title: Draft",
            "tags: [a]",
            "---",
            "# Draft",
            "",
            "| col | col |",
            "| --- | --- |",
            "| 1 | 2 |",
            "",
            "## Method",
            "First real sentence.",
        ]
        .join("\n");
        assert_eq!(card_snippet(&body, 180), "First real sentence.");
    }

    #[test]
    fn crlf_front_matter_is_dropped() {
        assert_eq!(card_snippet("---\r\nt: 1\r\n---\r\nBody", 180), "Body");
    }

    #[test]
    fn horizontal_rule_mid_note_is_not_front_matter() {
        assert_eq!(
            card_snippet("Intro.\n\n---\n\nMore.", 180),
            "Intro. --- More."
        );
    }

    #[test]
    fn unclosed_front_matter_is_kept() {
        assert_eq!(card_snippet("---\nBody only", 180), "--- Body only");
    }

    #[test]
    fn seven_hashes_is_not_a_heading() {
        assert_eq!(card_snippet("####### not heading", 180), "not heading");
    }

    #[test]
    fn images_links_and_comments_are_stripped() {
        assert_eq!(card_snippet("See ![alt](img.png) here", 180), "See here");
        assert_eq!(card_snippet("[label](http://x) end", 180), "label end");
        assert_eq!(card_snippet("a <!-- page 1 --> b", 180), "a b");
    }

    #[test]
    fn truncated_markup_at_the_end_is_stripped() {
        assert_eq!(card_snippet("text ![alt", 180), "text");
        assert_eq!(card_snippet("x <!-- still open", 180), "x");
        // A preview cut inside the opener itself (`<!-- page 2 -->` cut to `<!-`).
        assert_eq!(
            card_snippet(
                "x

<!-", 180
            ),
            "x"
        );
        assert_eq!(card_snippet("<!", 180), "");
        assert_eq!(card_snippet("a < b", 180), "a < b");
        assert_eq!(card_snippet("text ![cap](src", 180), "text");
    }

    #[test]
    fn unicode_whitespace_is_trimmed() {
        assert_eq!(card_snippet("\u{00A0}Body\u{2028}", 180), "Body");
    }

    #[test]
    fn budget_counts_utf16_units() {
        assert_eq!(card_snippet("héllo", 3), "hél…");
    }

    #[test]
    fn budget_never_splits_a_surrogate_pair() {
        // The TypeScript slice would keep a lone high surrogate; Rust drops the pair instead.
        assert_eq!(card_snippet("\u{1F642}\u{1F642}", 1), "…");
    }
}
