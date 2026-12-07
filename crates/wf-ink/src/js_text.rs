//! JavaScript text rules the engine shares with `wf_core::search::js_text`,
//! which re-exports them.

/// True for the ECMAScript `WhiteSpace` and `LineTerminator` code points.
#[must_use]
pub const fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\u{9}'..='\u{d}'
            | '\u{20}'
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Length in UTF-16 code units, as JS `String.length` counts.
#[must_use]
pub fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}
