//! JavaScript text rules: whitespace, `\p{L}|\p{N}` and UTF-16 length.

use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

pub use wf_ink::js_text::{is_js_whitespace, utf16_len};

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
