//! JavaScript text rules: whitespace, `\p{L}|\p{N}` and UTF-16 length.

use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

pub use wf_ink::js_text::{is_js_whitespace, utf16_len};

/// The characters JS `\s` matches (ECMAScript `WhiteSpace` and `LineTerminator`),
/// formatted as a regex character-class body.
pub(crate) const JS_SPACE: &str = "\t\n\u{0B}\u{0C}\r \u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}";

/// JS `String.prototype.trim`: trims ECMAScript whitespace from both ends.
#[must_use]
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// JS `String.prototype.trimStart`: trims leading ECMAScript whitespace.
#[must_use]
pub(crate) fn js_trim_start(s: &str) -> &str {
    s.trim_start_matches(is_js_whitespace)
}

/// JS `String.prototype.trimEnd`: trims trailing ECMAScript whitespace.
#[must_use]
pub(crate) fn js_trim_end(s: &str) -> &str {
    s.trim_end_matches(is_js_whitespace)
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
