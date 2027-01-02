//! Citation candidates and pattern mentions in the page text. A faithful port of
//! packages/core/src/features/reader/analysis/citations.ts.
//!
//! Offsets are UTF-16 units held as `f64`, as in the TS. Regex matches are UTF-8 byte offsets
//! and are converted with `utf16_len`.

// A port of JS string and number code: the casts map UTF-16 offsets and regex byte offsets to the
// numbers the TS produces, and the float comparisons are exact on integer offsets.
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::float_cmp
)]

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex_lite::Regex;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use unicode_properties::{GeneralCategory, GeneralCategoryGroup, UnicodeGeneralCategory};

use crate::papers::js_regex::compile;
use crate::reader_analysis::lines::{is_js_space, js_trim};
use crate::reader_analysis::text::{
    AnalysisPdfItem, MentionRectIndex, compose_spacing_accents, original_range,
    search_text_from_items, strip_invisible, surname_key,
};
use crate::reader_analysis::types::{
    AnalysisCitationMention, AnalysisPageTextRange, AnalysisParsedReference,
};
use crate::search::js_text::utf16_len;

/// A candidate citation span in the page text (`CitationCandidate`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CitationCandidate {
    /// Start offset in the raw page text, in UTF-16 units.
    pub start: f64,
    /// End offset in the raw page text, in UTF-16 units.
    pub end: f64,
    /// The raw text of the span.
    pub text: String,
    /// `numeric` or `author-year`.
    pub source: String,
    /// The authors part of an author-year candidate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(type = String))]
    pub authors: Option<String>,
    /// The year part of an author-year candidate, with any suffix letter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(type = String))]
    pub year: Option<String>,
}

/// The `page` argument of `findPatternCitationMentions`: its number, text and text items.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CitationPage {
    /// 1-based page number.
    pub number: f64,
    /// The page text, items concatenated with `\n` after each `hasEOL` item.
    pub text: String,
    /// The page's text items.
    pub items: Vec<AnalysisPdfItem>,
}

/// Shared single-pass `(UPPER_CLASS, LETTER_CLASS)` regex bodies for `regex-lite`.
static UNICODE_CLASSES: LazyLock<(String, String)> = LazyLock::new(build_unicode_classes);

/// Upper-case letters (`\p{Lu}`) as the body of a regex class.
pub(crate) fn upper_class() -> &'static str {
    &UNICODE_CLASSES.0
}

/// Letters (`\p{L}`) as the body of a regex class.
pub(crate) fn letter_class() -> &'static str {
    &UNICODE_CLASSES.1
}

/// A name (`NAME`): optional particles, then a capitalised word or an initial.
static NAME_RE: LazyLock<Option<Regex>> = LazyLock::new(|| compile(&name_pattern()).ok());

/// `AUTHOR_YEAR` without the year lookahead, which `author_year_hits` applies by hand.
static AUTHOR_YEAR_RE: LazyLock<Option<Regex>> =
    LazyLock::new(|| compile(&author_year_pattern()).ok());

/// `NUMBER_LIST`: bracketed numbers, ranges and lists.
static NUMBER_LIST_RE: LazyLock<Option<Regex>> = LazyLock::new(|| compile(NUMBER_LIST).ok());

/// "et al." in any case, as the TS `/et\.?\s*al\.?/i`.
static ET_AL_RE: LazyLock<Option<Regex>> = LazyLock::new(|| compile(r"(?i)et\.?\s*al\.?").ok());

/// Constant pattern; `None` (never reached) means no matches, not a panic.
const NUMBER_LIST: &str =
    r"\[\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?(?:\s*[,;]\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?)*\s*\]";

/// One author-year regex hit, as byte offsets into the text it was run on.
struct AuthorYearHit {
    start: usize,
    end: usize,
    authors: String,
    year: String,
}

/// Builds `\p{Lu}` and `\p{L}` regex class bodies in a single pass over Unicode scalars.
fn build_unicode_classes() -> (String, String) {
    let mut upper = String::new();
    let mut letter = String::new();
    let mut upper_run: Option<(char, char)> = None;
    let mut letter_run: Option<(char, char)> = None;
    for c in '\0'..='\u{10FFFF}' {
        if is_upper(c) {
            upper_run = Some(upper_run.map_or((c, c), |(lo, _)| (lo, c)));
        } else if let Some((lo, hi)) = upper_run.take() {
            push_range(&mut upper, lo, hi);
        }
        if is_letter(c) {
            letter_run = Some(letter_run.map_or((c, c), |(lo, _)| (lo, c)));
        } else if let Some((lo, hi)) = letter_run.take() {
            push_range(&mut letter, lo, hi);
        }
    }
    if let Some((lo, hi)) = upper_run {
        push_range(&mut upper, lo, hi);
    }
    if let Some((lo, hi)) = letter_run {
        push_range(&mut letter, lo, hi);
    }
    (upper, letter)
}

/// Appends one compact `\x{lo}` or `\x{lo}-\x{hi}` entry to a regex class body.
fn push_range(out: &mut String, lo: char, hi: char) {
    use std::fmt::Write;
    if lo == hi {
        let _ = write!(out, "\\x{{{:X}}}", u32::from(lo));
    } else {
        let _ = write!(out, "\\x{{{:X}}}-\\x{{{:X}}}", u32::from(lo), u32::from(hi));
    }
}

/// True for `\p{Lu}`.
fn is_upper(c: char) -> bool {
    c.general_category() == GeneralCategory::UppercaseLetter
}

/// True for `\p{L}`.
fn is_letter(c: char) -> bool {
    c.general_category_group() == GeneralCategoryGroup::Letter
}

/// True for `[\p{L}\d]`, the class the year lookahead excludes.
fn is_word_char(c: char) -> bool {
    is_letter(c) || c.is_ascii_digit()
}

/// The TS `NAME` pattern, with `\p{Lu}` and `\p{L}` spelled out as classes.
fn name_pattern() -> String {
    let upper = upper_class();
    let letter = letter_class();
    format!(
        r"(?:(?:van|von|de|der|den|del|da|di|la|le|du|dos|das)\s+)*(?:[{upper}][{letter}'\x{{2019}}\x{{2d}}]+|[{upper}]\.)"
    )
}

/// The TS `AUTHOR_YEAR` pattern. The year lookahead is left out; see `author_year_hits`.
fn author_year_pattern() -> String {
    let name = name_pattern();
    let authors = format!(r"{name}(?:\s+et\.?\s*al\.?|(?:,\s*{name})*,?\s*(?:and|&)\s*{name})?");
    format!(r"({authors})\s*(?:,\s*|\(\s*|\s+)((?:19|20)\d{{2}}[a-z]?)(?:\s*\))?")
}

/// The byte index just past the character at `index`.
fn next_char_index(text: &str, index: usize) -> usize {
    index + text[index..].chars().next().map_or(1, char::len_utf8)
}

/// Every author-year match, as JS `matchAll` finds them. A match whose year is followed by a
/// letter or digit is rejected, and the search resumes one character later, as the lookahead does.
fn author_year_hits(text: &str) -> Vec<AuthorYearHit> {
    let Some(re) = AUTHOR_YEAR_RE.as_ref() else {
        return Vec::new();
    };
    let mut hits = Vec::new();
    let mut pos = 0;
    while let Some(caps) = re.captures_at(text, pos) {
        let (Some(whole), Some(authors), Some(year)) = (caps.get(0), caps.get(1), caps.get(2))
        else {
            break;
        };
        if text[year.end()..].chars().next().is_some_and(is_word_char) {
            pos = next_char_index(text, whole.start());
            continue;
        }
        hits.push(AuthorYearHit {
            start: whole.start(),
            end: whole.end(),
            authors: authors.as_str().to_string(),
            year: year.as_str().to_string(),
        });
        pos = whole.end();
    }
    hits
}

/// The UTF-16 slice `units[start..end]`. A split surrogate pair becomes U+FFFD.
fn utf16_slice_units(units: &[u16], start: f64, end: f64) -> String {
    let len = units.len() as f64;
    let from = start.clamp(0.0, len) as usize;
    let to = end.clamp(0.0, len) as usize;
    if to <= from {
        return String::new();
    }
    String::from_utf16_lossy(&units[from..to])
}

/// Rolling `(utf8_byte, utf16_offset)` cursor for monotonically non-decreasing byte queries.
struct Utf16Cursor<'a> {
    text: &'a str,
    byte: usize,
    utf16: usize,
}

impl<'a> Utf16Cursor<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            byte: 0,
            utf16: 0,
        }
    }

    fn offset_at(&mut self, byte: usize) -> f64 {
        if byte < self.byte {
            self.byte = 0;
            self.utf16 = 0;
        }
        if byte > self.byte {
            self.utf16 += utf16_len(&self.text[self.byte..byte]);
            self.byte = byte;
        }
        self.utf16 as f64
    }
}

/// Precomputed bibliography lookup tables shared across all citations in a page or document.
pub(crate) struct ReferenceIndex<'a> {
    refs: &'a [AnalysisParsedReference],
    valid_numeric: HashSet<u64>,
    by_year_lead: HashMap<u64, HashMap<String, Vec<usize>>>,
    author_keys: Vec<Vec<String>>,
}

impl<'a> ReferenceIndex<'a> {
    #[must_use]
    pub(crate) fn new(refs: &'a [AnalysisParsedReference]) -> Self {
        let mut valid_numeric = HashSet::new();
        let mut by_year_lead: HashMap<u64, HashMap<String, Vec<usize>>> = HashMap::new();
        let mut author_keys = Vec::with_capacity(refs.len());
        for (idx, r) in refs.iter().enumerate() {
            if r.label.as_deref().is_some_and(|l| !l.is_empty()) && r.index.is_finite() {
                let _ = valid_numeric.insert((r.index + 0.0).to_bits());
            }
            let keys: Vec<String> = r.authors.iter().map(|a| surname_key(a)).collect();
            if let Some(year) = r.year.filter(|y| y.is_finite()) {
                let lead = keys.first().cloned().unwrap_or_default();
                by_year_lead
                    .entry((year + 0.0).to_bits())
                    .or_default()
                    .entry(lead)
                    .or_default()
                    .push(idx);
            }
            author_keys.push(keys);
        }
        Self {
            refs,
            valid_numeric,
            by_year_lead,
            author_keys,
        }
    }

    fn reference_indexes(&self, authors: &str, year: &str) -> Vec<f64> {
        let (Some(et_al), Some(name_re)) = (ET_AL_RE.as_ref(), NAME_RE.as_ref()) else {
            return Vec::new();
        };
        let is_et_al = et_al.is_match(authors);
        let stripped = et_al.replace_all(authors, "");
        let names: Vec<String> = name_re
            .find_iter(&stripped)
            .map(|m| surname_key(m.as_str()))
            .collect();
        let Some(first_name) = names.first() else {
            return Vec::new();
        };
        let Some(year_num) = year
            .get(..4)
            .and_then(|y| y.parse::<f64>().ok())
            .filter(|y| y.is_finite())
        else {
            return Vec::new();
        };
        let suffix = year.get(4..).unwrap_or("");
        let Some(candidates) = self
            .by_year_lead
            .get(&(year_num + 0.0).to_bits())
            .and_then(|by_lead| by_lead.get(first_name.as_str()))
        else {
            return Vec::new();
        };
        candidates
            .iter()
            .filter(|&&idx| {
                let r = &self.refs[idx];
                if !suffix.is_empty()
                    && r.year_suffix
                        .as_deref()
                        .is_some_and(|s| !s.is_empty() && s != suffix)
                {
                    return false;
                }
                if !is_et_al && names.len() > 1 {
                    let keys = &self.author_keys[idx];
                    return names
                        .iter()
                        .enumerate()
                        .all(|(i, name)| keys.get(i).map_or("", String::as_str) == name.as_str());
                }
                true
            })
            .map(|&idx| self.refs[idx].index)
            .collect()
    }

    fn numeric_indexes(&self, value: &str) -> Vec<f64> {
        let valid_len = self.valid_numeric.len() as f64;
        let mut result: Vec<f64> = Vec::new();
        let stripped: String = value.chars().filter(|c| !matches!(c, '[' | ']')).collect();
        for part in stripped.split([',', ';']) {
            let ends: Vec<f64> = part
                .split(['-', '\u{2013}', '\u{2014}'])
                .map(js_number)
                .collect();
            let (Some(&first), Some(&last)) = (ends.first(), ends.last()) else {
                return Vec::new();
            };
            if first == 0.0 || first.is_nan() || last == 0.0 || last.is_nan() {
                return Vec::new();
            }
            if last < first || last - first > valid_len {
                return Vec::new();
            }
            let mut n = first;
            while n <= last {
                if !n.is_finite() || !self.valid_numeric.contains(&(n + 0.0).to_bits()) {
                    return Vec::new();
                }
                if !result.contains(&n) {
                    result.push(n);
                }
                n += 1.0;
            }
        }
        result
    }

    #[must_use]
    pub(crate) fn match_author_year_text(&self, text: &str) -> Vec<f64> {
        let composed = compose_spacing_accents(text).nfkc().collect::<String>();
        let normalized = collapse_js_space(&strip_invisible(&composed));
        let mut out: Vec<f64> = Vec::new();
        for hit in author_year_hits(&normalized) {
            for index in self.reference_indexes(&hit.authors, &hit.year) {
                if !out.contains(&index) {
                    out.push(index);
                }
            }
        }
        out
    }
}

/// True when the unit before byte `index` is `[\p{L}\d]`. An astral character is two units in
/// the TS, so its low surrogate is neither a letter nor a digit there.
fn preceded_by_word_char(text: &str, index: usize) -> bool {
    text[..index]
        .chars()
        .next_back()
        .is_some_and(|c| c.len_utf16() == 1 && is_word_char(c))
}

/// JS `Number(part.trim())` for the digit runs `NUMBER_LIST` admits; anything else is `NaN`.
fn js_number(part: &str) -> f64 {
    let trimmed = js_trim(part);
    if trimmed.is_empty() {
        return 0.0;
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        trimmed.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// `text.replace(/\s+/g, " ")` over the JS whitespace set.
fn collapse_js_space(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for c in text.chars() {
        if is_js_space(c) {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

/// Entry indexes named by the author-year and numeric citations in `text`, deduplicated in
/// first-seen order. Twin of `matchAuthorYearText`.
#[must_use]
pub fn match_author_year_text(text: &str, refs: &[AnalysisParsedReference]) -> Vec<f64> {
    ReferenceIndex::new(refs).match_author_year_text(text)
}

/// True when `start..end` on `page` overlaps one of `ranges`. Twin of `inReferenceList`.
#[must_use]
pub fn in_reference_list(
    page: f64,
    start: f64,
    end: f64,
    ranges: &[AnalysisPageTextRange],
) -> bool {
    ranges
        .iter()
        .any(|range| range.page == page && start < range.end && end > range.start)
}

/// Numeric and author-year candidates in the page items using pre-encoded raw page UTF-16 units.
#[must_use]
pub(crate) fn find_citation_candidates_with_units(
    items: &[AnalysisPdfItem],
    raw_units: &[u16],
) -> Vec<CitationCandidate> {
    let search = search_text_from_items(items);
    let mut candidates = Vec::new();
    if let Some(number_list) = NUMBER_LIST_RE.as_ref() {
        let mut cursor = Utf16Cursor::new(&search.text);
        for m in number_list.find_iter(&search.text) {
            let u_start = cursor.offset_at(m.start());
            let u_end = cursor.offset_at(m.end());
            let [start, end] = original_range(&search, u_start, u_end);
            candidates.push(CitationCandidate {
                start,
                end,
                text: utf16_slice_units(raw_units, start, end),
                source: "numeric".to_string(),
                authors: None,
                year: None,
            });
        }
    }
    let mut cursor = Utf16Cursor::new(&search.text);
    for hit in author_year_hits(&search.text) {
        if hit.start > 0 && preceded_by_word_char(&search.text, hit.start) {
            continue;
        }
        let u_start = cursor.offset_at(hit.start);
        let u_end = cursor.offset_at(hit.end);
        let [start, end] = original_range(&search, u_start, u_end);
        candidates.push(CitationCandidate {
            start,
            end,
            text: utf16_slice_units(raw_units, start, end),
            source: "author-year".to_string(),
            authors: Some(hit.authors),
            year: Some(hit.year),
        });
    }
    candidates.sort_by(|a, b| a.start.total_cmp(&b.start));
    candidates
}

/// Numeric and author-year candidates in the page items, sorted by start. Twin of
/// `findCitationCandidates`.
#[must_use]
pub fn find_citation_candidates(items: &[AnalysisPdfItem]) -> Vec<CitationCandidate> {
    let raw_cap: usize = items
        .iter()
        .map(|item| item.str.len() + usize::from(item.has_eol))
        .sum();
    let mut raw = String::with_capacity(raw_cap);
    for item in items {
        raw.push_str(&item.str);
        if item.has_eol {
            raw.push('\n');
        }
    }
    let raw_units: Vec<u16> = raw.encode_utf16().collect();
    find_citation_candidates_with_units(items, &raw_units)
}

/// Borrowed counterpart to [`find_pattern_citation_mentions`] reusing pre-encoded UTF-16 units,
/// precomputed item rect spans, and a pre-indexed bibliography.
#[must_use]
pub(crate) fn find_pattern_citation_mentions_borrowed(
    page_number: f64,
    page_units: &[u16],
    rect_index: &MentionRectIndex<'_>,
    ref_index: &ReferenceIndex<'_>,
    excluded: &[AnalysisPageTextRange],
    candidates: &[CitationCandidate],
) -> Vec<AnalysisCitationMention> {
    let mut out: Vec<AnalysisCitationMention> = Vec::new();
    for candidate in candidates {
        let indexes = if ref_index.refs.is_empty() {
            Vec::new()
        } else if candidate.source == "numeric" {
            ref_index.numeric_indexes(&candidate.text)
        } else {
            ref_index.reference_indexes(
                candidate.authors.as_deref().unwrap_or(""),
                candidate.year.as_deref().unwrap_or(""),
            )
        };
        let (start, end) = (candidate.start, candidate.end);
        if indexes.is_empty() && !ref_index.refs.is_empty() {
            continue;
        }
        if in_reference_list(page_number, start, end, excluded) || end <= start {
            continue;
        }
        if out.iter().any(|hit| start < hit.end && end > hit.start) {
            continue;
        }
        let confidence = match indexes.len() {
            0 => 0.6,
            1 => 0.9,
            _ => 0.72,
        };
        out.push(AnalysisCitationMention {
            id: format!("pattern:{}:{}:{}", page_number, start, end),
            page: page_number,
            start,
            end,
            text: utf16_slice_units(page_units, start, end),
            rects: rect_index.rects(start, end),
            reference_indexes: indexes,
            source: candidate.source.clone(),
            confidence,
            target: None,
            destination_name: None,
            native_rects: None,
            span_source: Some("text".to_string()),
        });
    }
    out.sort_by(|a, b| a.start.total_cmp(&b.start));
    out
}

/// Pattern citation mentions on one page that name bibliography entries, sorted by start.
/// `candidates` of `None` are computed from the page items. Twin of
/// `findPatternCitationMentions`.
#[must_use]
pub fn find_pattern_citation_mentions(
    page: &CitationPage,
    refs: &[AnalysisParsedReference],
    excluded: &[AnalysisPageTextRange],
    candidates: Option<&[CitationCandidate]>,
) -> Vec<AnalysisCitationMention> {
    let page_units: Vec<u16> = page.text.encode_utf16().collect();
    let computed;
    let candidates = match candidates {
        Some(given) => given,
        None => {
            computed = find_citation_candidates(&page.items);
            &computed[..]
        }
    };
    let rect_index = MentionRectIndex::new(&page.items);
    let ref_index = ReferenceIndex::new(refs);
    find_pattern_citation_mentions_borrowed(
        page.number,
        &page_units,
        &rect_index,
        &ref_index,
        excluded,
        candidates,
    )
}

#[cfg(test)]
mod tests {
    use super::{
        AnalysisPageTextRange, AnalysisParsedReference, AnalysisPdfItem, CitationPage,
        find_citation_candidates, find_pattern_citation_mentions, in_reference_list,
        match_author_year_text,
    };

    fn item(text: &str) -> AnalysisPdfItem {
        AnalysisPdfItem {
            str: text.to_string(),
            transform: vec![1.0, 0.0, 0.0, 10.0, 0.0, 0.0],
            width: 6.0 * text.chars().count() as f64,
            height: 10.0,
            has_eol: false,
            font_ascent: None,
            font_descent: None,
            font_name: None,
        }
    }

    fn reference(
        index: f64,
        label: Option<&str>,
        authors: &[&str],
        year: f64,
    ) -> AnalysisParsedReference {
        AnalysisParsedReference {
            index,
            label: label.map(str::to_string),
            raw: String::new(),
            page: 9.0,
            x: 0.0,
            y: 0.0,
            authors: authors.iter().map(ToString::to_string).collect(),
            year: Some(year),
            ..Default::default()
        }
    }

    #[test]
    fn author_year_names_the_entry_with_et_al() {
        let refs = [reference(1.0, Some("[1]"), &["Smith", "Jones"], 2014.0)];
        assert_eq!(
            match_author_year_text("As shown by Smith et al., 2014a.", &refs),
            vec![1.0]
        );
    }

    #[test]
    fn year_followed_by_a_letter_is_no_citation() {
        let refs = [reference(1.0, Some("[1]"), &["Smith"], 2014.0)];
        assert!(match_author_year_text("Smith 2014ab", &refs).is_empty());
    }

    #[test]
    fn numeric_candidate_keeps_raw_bracket_text() {
        let candidates = find_citation_candidates(&[item("see "), item("[1, 3-4]")]);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].text, "[1, 3-4]");
        assert_eq!(candidates[0].start, 4.0);
        assert_eq!(candidates[0].source, "numeric");
    }

    #[test]
    fn numeric_list_names_labelled_entries_with_middling_confidence() {
        let refs: Vec<AnalysisParsedReference> = (1..=4)
            .map(|n| reference(f64::from(n), Some(&format!("[{n}]")), &["X"], 2000.0))
            .collect();
        let page = CitationPage {
            number: 2.0,
            text: "see [1, 3-4]".to_string(),
            items: vec![item("see "), item("[1, 3-4]")],
        };
        let mentions = find_pattern_citation_mentions(&page, &refs, &[], None);
        assert_eq!(mentions.len(), 1);
        assert_eq!(mentions[0].reference_indexes, vec![1.0, 3.0, 4.0]);
        assert_eq!(mentions[0].confidence, 0.72);
        assert_eq!(mentions[0].id, "pattern:2:4:12");
        assert_eq!(mentions[0].span_source.as_deref(), Some("text"));
    }

    #[test]
    fn letter_before_author_name_is_no_candidate() {
        let candidates = find_citation_candidates(&[item("xSmith 2014")]);
        assert!(candidates.is_empty());
    }

    #[test]
    fn reference_list_overlap_is_half_open() {
        let ranges = [AnalysisPageTextRange {
            page: 3.0,
            start: 10.0,
            end: 20.0,
        }];
        assert!(in_reference_list(3.0, 15.0, 16.0, &ranges));
        assert!(!in_reference_list(3.0, 20.0, 25.0, &ranges));
        assert!(!in_reference_list(4.0, 15.0, 16.0, &ranges));
    }
}
