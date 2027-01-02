//! JS `String.prototype.localeCompare` with no locale, approximated for the
//! strings WeaveForge sorts: paths, outline numbers and titles.

use std::cmp::Ordering;

use unicode_normalization::UnicodeNormalization;
use unicode_properties::{GeneralCategory, UnicodeGeneralCategory};

use crate::reader_analysis::lines::is_js_space;

/// ASCII in ICU root collation order: whitespace (with the next-line, line and
/// paragraph separators after CR) and punctuation, then symbols, digits, letters.
const COLLATION: &str = "\t\n\u{0B}\u{0C}\r\u{85}\u{2028}\u{2029} _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz";

/// Sentinel in [`ASCII_RANK`] for ASCII control bytes outside [`COLLATION`].
const IGNORABLE_ASCII: u8 = u8::MAX;

/// Compile-time lookup: UTF-8 byte offset in [`COLLATION`] for every non-ignorable
/// ASCII byte (case-folded), or [`IGNORABLE_ASCII`] for ignorable ASCII controls.
#[allow(
    clippy::cast_possible_truncation,
    reason = "COLLATION is 82 bytes (< u8::MAX)"
)]
const ASCII_RANK: [u8; 128] = {
    let mut table = [IGNORABLE_ASCII; 128];
    let bytes = COLLATION.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b < 128 {
            table[b as usize] = i as u8;
            if b >= b'a' && b <= b'z' {
                table[(b - b'a' + b'A') as usize] = i as u8;
            }
        }
        i += 1;
    }
    table
};

/// UTF-8 byte offset of `c` in [`COLLATION`], matching `COLLATION.find(c)`.
#[inline]
fn collation_offset(c: char) -> Option<u32> {
    if c.is_ascii() {
        let rank = ASCII_RANK[c as usize];
        return (rank != IGNORABLE_ASCII).then(|| u32::from(rank));
    }
    match c {
        '\u{85}' => Some(5),
        '\u{2028}' => Some(7),
        '\u{2029}' => Some(10),
        _ => None,
    }
}

/// A char lower-cased, and its base letter when it is a Latin-1 accented one.
#[inline]
fn fold(c: char) -> (char, Option<char>) {
    if c.is_ascii() {
        return (c.to_ascii_lowercase(), None);
    }
    let lower = c.to_lowercase().next().unwrap_or(c);
    let base = match lower {
        '\u{e0}'..='\u{e5}' => Some('a'),
        '\u{e7}' => Some('c'),
        '\u{e8}'..='\u{eb}' => Some('e'),
        '\u{ec}'..='\u{ef}' => Some('i'),
        '\u{f1}' => Some('n'),
        '\u{f2}'..='\u{f6}' | '\u{f8}' => Some('o'),
        '\u{f9}'..='\u{fc}' => Some('u'),
        '\u{fd}' | '\u{ff}' => Some('y'),
        _ => None,
    };
    (lower, base)
}

/// True for chars ICU collation ignores: controls outside [`COLLATION`] and
/// zero-width format chars.
#[inline]
fn is_ignorable(c: char) -> bool {
    (c.is_control() && collation_offset(c).is_none())
        || matches!(
            c,
            '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}'
        )
}

/// The chars that take part in collation, with non-ASCII spaces outside
/// [`COLLATION`] read as a space.
fn collated(s: &str) -> impl Iterator<Item = char> + '_ {
    s.chars().filter(|&c| !is_ignorable(c)).map(|c| {
        if !c.is_ascii() && is_js_space(c) && collation_offset(c).is_none() {
            ' '
        } else {
            c
        }
    })
}

/// Room for every code point between two [`COLLATION`] places.
const SLOT: u32 = 1 << 21;

/// Weight just below the [`COLLATION`] place of `anchor`, ordered by code point.
#[inline]
fn before(anchor: u8, key: char) -> u32 {
    u32::from(ASCII_RANK[usize::from(anchor)]) * SLOT - 0x11_0000 + u32::from(key)
}

/// Primary weight of a char given its already-folded `(lower, base)`.
/// Like ICU, other symbols (emoji, arrows) sort just before `$`, other currency
/// signs between `$` and the digits, and any other char after every ASCII one.
/// Within each group, by code point.
#[inline]
fn primary_weight_folded(lower: char, base: Option<char>) -> u32 {
    let key = base.unwrap_or(lower);
    if let Some(at) = collation_offset(key) {
        return at * SLOT;
    }
    match key.general_category() {
        GeneralCategory::CurrencySymbol => before(b'0', key),
        GeneralCategory::OtherSymbol
        | GeneralCategory::MathSymbol
        | GeneralCategory::ModifierSymbol => before(b'$', key),
        _ => u32::try_from(COLLATION.len()).unwrap_or(0) * SLOT + u32::from(key),
    }
}

/// Primary weight of a char: its place in [`COLLATION`], case and accent folded.
#[inline]
fn primary_weight(c: char) -> u32 {
    let (lower, base) = fold(c);
    primary_weight_folded(lower, base)
}

/// Accent weight of `\u{df}`, above every code point.
const SHARP_S_ACCENT: u32 = 0x11_0000;

/// One collation element: primary weight, accent weight, 1 when upper case.
type Element = (u32, u32, u8);

/// Collation elements of a string. ASCII and Latin-1 letters map one to one; other chars
/// expand by NFKD (ICU sorts `\u{1c6}` as `dz` with a caron, `\u{fb01}` as `fi`), with
/// combining marks raising the accent weight of the letter before them.
fn elements(s: &str) -> Vec<Element> {
    let mut out: Vec<Element> = Vec::with_capacity(s.len());
    for c in collated(s) {
        if c.is_ascii() {
            let rank = u32::from(ASCII_RANK[c as usize]);
            out.push((rank * SLOT, 0, u8::from(c.is_ascii_uppercase())));
            continue;
        }
        let (lower, base) = fold(c);
        if base.is_some() || c == '\u{f8}' || c == '\u{d8}' {
            let accent = if base.is_some() { u32::from(lower) } else { 0 };
            out.push((
                primary_weight_folded(lower, base),
                accent,
                u8::from(c.is_uppercase()),
            ));
            continue;
        }
        if c == '\u{df}' {
            // ICU sorts `\u{df}` as `ss` but after any accented or upper-case `ss`.
            let s_weight = u32::from(ASCII_RANK[usize::from(b's')]) * SLOT;
            out.extend([(s_weight, SHARP_S_ACCENT, 0), (s_weight, 0, 0)]);
            continue;
        }
        for d in c.nfkd() {
            let is_mark = d.general_category() == GeneralCategory::NonspacingMark;
            match out.last_mut() {
                Some(last) if is_mark => last.1 = last.1.max(u32::from(d)),
                _ => out.push((primary_weight(d), 0, u8::from(d.is_uppercase()))),
            }
        }
    }
    out
}

/// Zero-allocation single-pass comparison when both strings are pure ASCII.
///
/// Every non-ignorable ASCII byte has `accent_weight == 0`, so primary rank
/// decides immediately on the first mismatch and the first differing ASCII case
/// bit decides ties when primary ranks and lengths match identically.
#[inline]
fn locale_compare_ascii(a: &[u8], b: &[u8]) -> Ordering {
    let mut ia = a
        .iter()
        .copied()
        .filter(|&x| ASCII_RANK[usize::from(x)] != IGNORABLE_ASCII);
    let mut ib = b
        .iter()
        .copied()
        .filter(|&x| ASCII_RANK[usize::from(x)] != IGNORABLE_ASCII);
    let mut case_tie = Ordering::Equal;
    loop {
        match (ia.next(), ib.next()) {
            (Some(ba), Some(bb)) => {
                let ord = ASCII_RANK[usize::from(ba)].cmp(&ASCII_RANK[usize::from(bb)]);
                if ord != Ordering::Equal {
                    return ord;
                }
                if case_tie == Ordering::Equal {
                    case_tie = ba.is_ascii_uppercase().cmp(&bb.is_ascii_uppercase());
                }
            }
            (Some(_), None) => return Ordering::Greater,
            (None, Some(_)) => return Ordering::Less,
            (None, None) => return case_tie,
        }
    }
}

/// `a.localeCompare(b)` as an ordering: by collation weight with case and Latin-1
/// accents folded, then unaccented before accented, then lower case before upper
/// case. Controls and zero-width chars are ignored and Unicode spaces read as a
/// space, and other letters expand by NFKD. Exact for printable ASCII; chars with no
/// decomposition sort by code point.
#[must_use]
pub fn locale_compare(a: &str, b: &str) -> Ordering {
    if a.is_ascii() && b.is_ascii() {
        return locale_compare_ascii(a.as_bytes(), b.as_bytes());
    }
    let (a, b) = (elements(a), elements(b));
    let by = |key: fn(&Element) -> u32| a.iter().map(key).cmp(b.iter().map(key));
    by(|e| e.0)
        .then_with(|| by(|e| e.1))
        .then_with(|| by(|e| u32::from(e.2)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn case_blind_first_then_lower_before_upper() {
        assert_eq!(locale_compare("a", "B"), Ordering::Less);
        assert_eq!(locale_compare("a", "A"), Ordering::Less);
        assert_eq!(locale_compare("Ab", "aB"), Ordering::Greater);
        assert_eq!(locale_compare("x", "x"), Ordering::Equal);
    }

    #[test]
    fn punctuation_before_digits_before_letters() {
        assert_eq!(locale_compare("a_b", "a-b"), Ordering::Less);
        assert_eq!(locale_compare("a/b", "a.b"), Ordering::Greater);
        assert_eq!(locale_compare("9", "a"), Ordering::Less);
        assert_eq!(locale_compare("10", "9"), Ordering::Less);
        assert_eq!(locale_compare("", "a"), Ordering::Less);
    }

    #[test]
    fn latin_accents_sort_with_their_base_letter() {
        assert_eq!(locale_compare("\u{c9}t\u{e9}", "intro"), Ordering::Less);
        assert_eq!(locale_compare("ete", "\u{c9}t\u{e9}"), Ordering::Less);
        assert_eq!(
            locale_compare("\u{e9}t\u{e9}", "\u{c9}t\u{e9}"),
            Ordering::Less
        );
        assert_eq!(locale_compare("\u{e9}", "f"), Ordering::Less);
    }

    #[test]
    fn controls_ignored_and_unicode_spaces_sort_as_space() {
        assert_eq!(locale_compare("a\u{7}b", "ab"), Ordering::Equal);
        assert_eq!(locale_compare("\u{200b}b", "a"), Ordering::Greater);
        assert_eq!(locale_compare("\u{2003}z", "\u{1c6}a"), Ordering::Less);
        assert_eq!(locale_compare("\u{2028}<x", "\u{a0}\u{a0}"), Ordering::Less);
        assert_eq!(locale_compare("\r\n#", "\u{2028}\n"), Ordering::Less);
    }

    #[test]
    fn compatibility_letters_expand_as_icu_does() {
        assert_eq!(
            locale_compare("\u{1c6}a", "\u{f1}and\u{fa}"),
            Ordering::Less
        );
        assert_eq!(locale_compare("dza", "\u{1c6}a"), Ordering::Less);
        assert_eq!(locale_compare("\u{1c6}a", "dzb"), Ordering::Less);
        assert_eq!(locale_compare("\u{fb01}x", "fiy"), Ordering::Less);
        assert_eq!(locale_compare("stra\u{df}e", "strasz"), Ordering::Less);
        assert_eq!(locale_compare("\u{17e}", "z"), Ordering::Greater);
        assert_eq!(locale_compare("\u{17e}", "za"), Ordering::Less);
        assert_eq!(locale_compare("stra\u{df}e", "Strasse"), Ordering::Greater);
        assert_eq!(locale_compare("\u{df}a", "Ssa"), Ordering::Greater);
        assert_eq!(locale_compare("\u{df}a", "s\u{161}a"), Ordering::Greater);
        assert_eq!(locale_compare("\u{df}a", "\u{15b}sa"), Ordering::Greater);
        assert_eq!(
            locale_compare("Stra\u{df}e", "stra\u{df}e"),
            Ordering::Greater
        );
    }

    #[test]
    fn symbols_sort_before_dollar_and_currency_before_digits() {
        assert_eq!(locale_compare("\u{1f642}", "$"), Ordering::Less);
        assert_eq!(locale_compare("\u{1f642}", "~"), Ordering::Greater);
        assert_eq!(locale_compare("\u{1f642}", "\u{20ac}"), Ordering::Less);
        assert_eq!(locale_compare("\u{20ac}", "0"), Ordering::Less);
        assert_eq!(locale_compare("\u{1f642} smile", "a"), Ordering::Less);
    }

    #[test]
    fn ascii_fast_path_matches_elements_on_all_ascii_bytes_and_cases() {
        assert_eq!(COLLATION.find('\u{85}'), Some(5));
        assert_eq!(COLLATION.find('\u{2028}'), Some(7));
        assert_eq!(COLLATION.find('\u{2029}'), Some(10));
        let by_elements = |a: &str, b: &str| {
            let (ea, eb) = (elements(a), elements(b));
            let by = |key: fn(&Element) -> u32| ea.iter().map(key).cmp(eb.iter().map(key));
            by(|e| e.0)
                .then_with(|| by(|e| e.1))
                .then_with(|| by(|e| u32::from(e.2)))
        };
        for a in 0u8..128 {
            let sa = [a];
            let sa = std::str::from_utf8(&sa).expect("ascii");
            for b in 0u8..128 {
                let sb = [b];
                let sb = std::str::from_utf8(&sb).expect("ascii");
                assert_eq!(
                    locale_compare(sa, sb),
                    by_elements(sa, sb),
                    "mismatch for bytes {a:#x} vs {b:#x}"
                );
            }
        }
        let samples = [
            "", "a", "A", "ab", "aB", "Ab", "AB", "a\x00b", "a\x07b", "a\x7fB", "a_b", "a-b", "10",
            "9", "Note 1", "note 1", "NOTE 1", "Note 10", "Alpha", "alpha",
        ];
        for x in samples {
            for y in samples {
                assert_eq!(locale_compare(x, y), by_elements(x, y), "{x:?} vs {y:?}");
            }
        }
    }
}
