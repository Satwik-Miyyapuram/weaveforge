//! JavaScript text rules: whitespace, `trim()`, `\p{L}|\p{N}`, UTF-16 length and order.

use std::cmp::Ordering;

use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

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

/// JS `s.trim()`: strips [`is_js_whitespace`] from both ends.
#[must_use]
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// JS `s.trimStart()`.
#[must_use]
pub fn js_trim_start(s: &str) -> &str {
    s.trim_start_matches(is_js_whitespace)
}

/// JS `s.trimEnd()`.
#[must_use]
pub fn js_trim_end(s: &str) -> &str {
    s.trim_end_matches(is_js_whitespace)
}

/// UTF-16 code unit order, as JS `<` and the default `sort()` compare strings.
#[must_use]
pub fn utf16_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Length in UTF-16 code units, as JS `String.length` counts.
#[must_use]
pub fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// True for JS `\p{L}` or `\p{N}`. Not `char::is_alphabetic`, which also accepts marks.
/// ASCII takes a fast path: only `[0-9A-Za-z]` are letters or numbers there.
#[must_use]
pub fn is_letter_or_number(ch: char) -> bool {
    if ch.is_ascii() {
        return ch.is_ascii_alphanumeric();
    }
    matches!(
        ch.general_category_group(),
        GeneralCategoryGroup::Letter | GeneralCategoryGroup::Number
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trim_strips_js_whitespace_only() {
        assert_eq!(js_trim("\u{feff}\u{3000} a b\u{a0}\n"), "a b");
        assert_eq!(js_trim_start("\u{2028}x "), "x ");
        assert_eq!(js_trim_end(" x\u{202f}"), " x");
        // U+0085 (NEL) is Rust whitespace but not JS whitespace.
        assert_eq!(js_trim("\u{85}x"), "\u{85}x");
    }

    #[test]
    fn utf16_order_puts_astral_before_high_bmp() {
        // U+1F600 is D83D DE00 in UTF-16, below U+FF5E; by scalar value it is above.
        assert_eq!(utf16_cmp("\u{1f600}", "\u{ff5e}"), Ordering::Less);
        assert_eq!(utf16_cmp("a", "b"), Ordering::Less);
        assert_eq!(utf16_cmp("", ""), Ordering::Equal);
    }
}
