//! Choosing among an engine's readings of each word, and saying how sure the
//! choice is. A port of `packages/core/src/ink/parts.ts`; see its header for
//! the reasoning behind each rule.
//!
//! Lengths and edit distances count UTF-16 units, and `\p{L}` / `\p{N}` are
//! Unicode general categories, as in the JS.

use std::collections::HashSet;

use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use super::js_math;
use super::recognise::{INK_UNSURE_CONFIDENCE, map_ink_confidence};
use crate::js_text::{is_js_whitespace, utf16_len};

/// The most an engine's line may score; `1` marks a line a person corrected.
pub const INK_ENGINE_MAX_CONFIDENCE: f64 = 0.95;

/// An engine's line confidence, capped at `INK_ENGINE_MAX_CONFIDENCE` so a machine
/// reading never claims certainty a person's correction would.
#[must_use]
pub fn capped_engine_confidence(conf: f64) -> f64 {
    js_math::min(conf, INK_ENGINE_MAX_CONFIDENCE)
}

/// How much each unsure word costs a line, as a share of its words.
const UNSURE_PENALTY: f64 = 0.5;

/// The most a line with any unsure word may score: under the underline threshold.
const UNSURE_LINE_MAX: f64 = INK_UNSURE_CONFIDENCE - 0.05;

/// Line alternatives offered for correction.
const MAX_LINE_ALTERNATIVES: usize = 4;

/// One word as the engine read it: readings best-first, and the dictionary's
/// verdict on each (absent when the machine had no dictionary).
#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize)]
pub struct InkWordReadings {
    /// Readings, best first.
    pub candidates: Vec<String>,
    #[serde(default)]
    /// Whether the dictionary knows each reading, parallel to `candidates`.
    pub known: Option<Vec<bool>>,
    /// This word and the next read as one, when the dictionary knows the joined reading.
    #[serde(default)]
    pub join: Option<String>,
}

/// A recognised line: text, confidence, and whole-line alternatives (omitted when none).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RecognisedLine {
    /// The chosen text.
    pub text: String,
    /// Confidence in `[0, 1]`.
    pub conf: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    /// Other readings of the whole line, best first.
    pub alternatives: Option<Vec<String>>,
}

/// JS `String.prototype.trim`.
fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn is_letter(ch: char) -> bool {
    ch.general_category_group() == GeneralCategoryGroup::Letter
}

/// `word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")`.
fn fold(word: &str) -> String {
    word.to_lowercase()
        .chars()
        .filter(|&ch| {
            matches!(
                ch.general_category_group(),
                GeneralCategoryGroup::Letter | GeneralCategoryGroup::Number
            )
        })
        .collect()
}

/// `/\p{L}/u.test(word)`.
fn has_letters(word: &str) -> bool {
    word.chars().any(is_letter)
}

/// Edit distance over UTF-16 units, stopping early once it passes `limit`.
fn distance_within(a: &[u16], b: &[u16], limit: usize) -> bool {
    if a.len().abs_diff(b.len()) > limit {
        return false;
    }
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut row = vec![0; b.len() + 1];
    for (i, &ca) in a.iter().enumerate() {
        row[0] = i + 1;
        let mut best = i + 1;
        for (j, &cb) in b.iter().enumerate() {
            let cost = previous[j] + usize::from(ca != cb);
            let value = cost.min(previous[j + 1] + 1).min(row[j] + 1);
            row[j + 1] = value;
            best = best.min(value);
        }
        if best > limit {
            return false;
        }
        std::mem::swap(&mut previous, &mut row);
    }
    previous[b.len()] <= limit
}

/// Whether a misread is close enough to a workspace term that the title
/// post-match will mend it, so it must not be cut in two.
fn near_vocabulary(word: &str, vocabulary: &HashSet<String>) -> bool {
    let folded: Vec<u16> = fold(word).encode_utf16().collect();
    if folded.len() < 5 {
        return false;
    }
    let limit = (folded.len() / 4).max(1);
    vocabulary.iter().any(|term| {
        let len = utf16_len(term);
        if len < 5 || folded.len().abs_diff(len) > limit {
            return false;
        }
        let term: Vec<u16> = term.encode_utf16().collect();
        distance_within(&folded, &term, limit)
    })
}

/// `/^[\p{L}]+[-/][\p{L}]+$/u`.
fn is_split_compound(reading: &str) -> bool {
    let Some(at) = reading.find(['-', '/']) else {
        return false;
    };
    let (head, tail) = (&reading[..at], &reading[at + 1..]);
    !head.is_empty()
        && !tail.is_empty()
        && head.chars().all(is_letter)
        && tail.chars().all(is_letter)
}

/// A hyphenated or slashed reading the engine's pick lacks is two words run together.
fn unjoined(reading: &str, top: &str) -> String {
    if top.contains(['-', '/']) || !is_split_compound(reading) {
        return reading.to_owned();
    }
    reading.replacen(['-', '/'], " ", 1)
}

/// Every word of every vocabulary entry, folded: hyphenated terms both whole and in parts.
#[must_use]
pub fn ink_vocabulary_words(vocabulary: &[String]) -> HashSet<String> {
    let mut out = HashSet::new();
    for entry in vocabulary {
        // Empty tokens from runs of whitespace fold to "" and are skipped, as
        // the JS `split(/\s+/)` edge tokens are.
        for token in entry.split(is_js_whitespace) {
            let whole = fold(token);
            if utf16_len(&whole) >= 2 {
                let _ = out.insert(whole);
            }
            for part in token.split(['-', '_', '/']) {
                let folded = fold(part);
                if utf16_len(&folded) >= 3 {
                    let _ = out.insert(folded);
                }
            }
        }
    }
    out
}

#[derive(Debug, Clone)]
struct Chosen {
    text: String,
    sure: bool,
    /// The engine's own pick was a non-word, even if another reading was kept.
    doubted: bool,
    /// The other readings worth offering, best first.
    others: Vec<String>,
}

/// Splits leading and trailing non-alphanumeric punctuation around the word core.
fn split_surrounding_punct(word: &str) -> (&str, &str, &str) {
    let is_word = |ch: char| {
        matches!(
            ch.general_category_group(),
            GeneralCategoryGroup::Letter | GeneralCategoryGroup::Number
        )
    };
    let start = word.find(is_word).unwrap_or(word.len());
    let rest = &word[start..];
    let end = rest.rfind(is_word).map_or(0, |i| {
        i + rest[i..].chars().next().map_or(0, char::len_utf8)
    });
    (&word[..start], &rest[..end], &rest[end..])
}

/// Preserves `top`'s leading/trailing non-alphanumeric punctuation when a
/// dictionary/vocabulary alternate lacks it (e.g. `"lorown,"` -> `"brown,"`).
fn preserve_surrounding_punct(top: &str, replacement: &str) -> String {
    let (top_pre, _, top_suf) = split_surrounding_punct(top);
    if top_pre.is_empty() && top_suf.is_empty() {
        return replacement.to_owned();
    }
    let (rep_pre, _, rep_suf) = split_surrounding_punct(replacement);
    let pre = if rep_pre.is_empty() { top_pre } else { "" };
    let suf = if rep_suf.is_empty() { top_suf } else { "" };
    if pre.is_empty() && suf.is_empty() {
        return replacement.to_owned();
    }
    format!("{pre}{replacement}{suf}")
}

/// True for short alphanumeric ML/math identifiers mixing letters and digits
/// strictly as `<letters><digits>` or `<digits><letters>` (e.g. `L2`, `F1`,
/// `3D`, `x1`, `v2`, `p0`, `GPT4`, `ResNet50`), while returning false for
/// embedded-digit misreads like `m0del` or `smith2O21`.
fn is_alphanumeric_token(word: &str) -> bool {
    let (_, core, _) = split_surrounding_punct(word);
    if core.len() < 2 || core.len() > 16 || !core.chars().all(|c| c.is_ascii_alphanumeric()) {
        return false;
    }
    let bytes = core.as_bytes();
    let letters_prefix = bytes.iter().take_while(|b| b.is_ascii_alphabetic()).count();
    if letters_prefix > 0 && letters_prefix < bytes.len() {
        return bytes[letters_prefix..].iter().all(u8::is_ascii_digit);
    }
    let digits_prefix = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    if digits_prefix > 0 && digits_prefix < bytes.len() {
        return bytes[digits_prefix..].iter().all(u8::is_ascii_alphabetic);
    }
    false
}

/// Decides whether `top` should be protected as technical casing (`Some(sure)`)
/// instead of being replaced by spellcheck (`None`).
///
/// Protects PascalCase (`ResNet`, `PyTorch`, `LaTeX`), deliberate prefix-lower
/// CamelCase (`dSprites`, `iPhone`), 2–3 letter ALL-CAPS acronyms (`VAE`, `CNN`,
/// `RNN`, `API`, `ML`), and 4–5 letter vowel-less acronyms (`LSTM`, `HTML`),
/// while allowing spellcheck to repair accidental mixed-case misreads
/// (`loRown` -> `brown`, `wOrld` -> `world`) and 4–5 letter ALL-CAPS typos
/// that have an edit-distance-1 known alternate (`HELO` -> `HELLO`).
fn technical_casing_protection(
    top: &str,
    eligible: &[&str],
    is_known: &impl Fn(&str) -> Option<bool>,
) -> Option<bool> {
    let letters: Vec<char> = top.chars().filter(|&c| is_letter(c)).collect();
    if letters.len() < 2 {
        return None;
    }
    let top_folded = fold(top);
    let case_match = || {
        eligible
            .iter()
            .copied()
            .any(|c| is_known(c) == Some(true) && fold(c) == top_folded)
    };
    let has_lower = letters.iter().any(|c| c.is_lowercase());
    let has_internal_upper = letters.iter().skip(1).any(|c| c.is_uppercase());
    if has_lower && has_internal_upper {
        if letters[0].is_uppercase() {
            return Some(case_match());
        }
        // Lowercase start: only `xY...` (`dSprites`, `iPhone`) is plausible CamelCase;
        // accidental mid-word capitals like `loRown` fall through to spellcheck.
        if !letters[1].is_uppercase() {
            return None;
        }
        // If there is a known all-lowercase exact-folded dictionary word (e.g. `wOrld` -> `world`),
        // let spellcheck normalize it rather than preserving accidental casing.
        let has_lowercase_word = eligible.iter().copied().any(|c| {
            is_known(c) == Some(true)
                && fold(c) == top_folded
                && c.chars()
                    .filter(|&ch| is_letter(ch))
                    .all(char::is_lowercase)
        });
        if has_lowercase_word {
            return None;
        }
        return Some(case_match());
    }
    if letters.len() <= 5 && letters.iter().all(char::is_ascii_uppercase) {
        if letters.len() <= 3 {
            return Some(case_match());
        }
        let has_vowel = letters
            .iter()
            .any(|c| matches!(c, 'A' | 'E' | 'I' | 'O' | 'U'));
        if !has_vowel {
            return Some(case_match());
        }
        let top_u16: Vec<u16> = top_folded.encode_utf16().collect();
        let has_close_known = eligible.iter().copied().any(|c| {
            if is_known(c) != Some(true) {
                return false;
            }
            let cand_u16: Vec<u16> = fold(c).encode_utf16().collect();
            distance_within(&top_u16, &cand_u16, 1)
        });
        if has_close_known {
            return None;
        }
        return Some(case_match());
    }
    None
}

fn ranked_others(
    candidates: &[&str],
    chosen: &str,
    min_length: usize,
    is_known: &impl Fn(&str) -> Option<bool>,
) -> Vec<String> {
    let text_folded = fold(chosen);
    let (mut others, rest): (Vec<String>, Vec<String>) = candidates
        .iter()
        .copied()
        .filter(|&c| {
            let folded = fold(c);
            c != chosen && folded != text_folded && utf16_len(&folded) >= min_length
        })
        .map(str::to_owned)
        .partition(|c| is_known(c) == Some(true));
    others.extend(rest);
    others
}

/// The reading to keep for one word; `None` when it has no non-blank reading.
fn choose_reading(word: &InkWordReadings, vocabulary: &HashSet<String>) -> Option<Chosen> {
    let candidates: Vec<&str> = word
        .candidates
        .iter()
        .map(String::as_str)
        .filter(|c| !js_trim(c).is_empty())
        .collect();
    let top = *candidates.first()?;
    let known = word
        .known
        .as_ref()
        .filter(|known| known.len() == word.candidates.len());
    // `known[word.candidates.indexOf(candidate)]`.
    let is_known = |candidate: &str| -> Option<bool> {
        let known = known?;
        let index = word.candidates.iter().position(|c| c == candidate)?;
        known.get(index).copied()
    };
    let min_length = utf16_len(&fold(top)).min(3);
    let splits_allowed = !near_vocabulary(top, vocabulary);
    let eligible: Vec<&str> = candidates
        .iter()
        .copied()
        .filter(|c| utf16_len(&fold(c)) >= min_length && (splits_allowed || !c.contains(' ')))
        .collect();

    let displaces = |c: &str| {
        c == top
            || if known.is_some() {
                is_known(top) != Some(true)
                    || (is_known(c) == Some(false) && utf16_len(&fold(c)) >= 5)
            } else {
                utf16_len(&fold(c)) >= 5
            }
    };
    let in_vocabulary = eligible
        .iter()
        .copied()
        .find(|c| vocabulary.contains(&fold(c)) && displaces(c));
    let is_alnum = is_alphanumeric_token(top);
    let (text, sure) = if let Some(term) = in_vocabulary {
        let kept = if term == top {
            term.to_owned()
        } else {
            preserve_surrounding_punct(top, term)
        };
        (kept, true)
    } else if !has_letters(top) || is_known(top) != Some(false) || is_alnum {
        (top.to_owned(), true)
    } else if let Some(case_sure) = technical_casing_protection(top, &eligible, &is_known) {
        (top.to_owned(), case_sure)
    } else if let Some(word) = eligible.iter().copied().find(|c| is_known(c) == Some(true)) {
        (preserve_surrounding_punct(top, &unjoined(word, top)), true)
    } else {
        (top.to_owned(), false)
    };
    let others = ranked_others(&candidates, &text, min_length, &is_known);
    let doubted = has_letters(top) && is_known(top) == Some(false) && !is_alnum;
    Some(Chosen {
        text,
        sure,
        doubted,
        others,
    })
}

fn is_closing_punct(token: &str) -> bool {
    !token.is_empty()
        && token
            .chars()
            .all(|c| matches!(c, ',' | '.' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '%'))
}

fn is_apostrophe(token: &str) -> bool {
    token == "'" || token == "\u{2019}"
}

fn is_contraction_tail(token: &str) -> bool {
    let Some(rest) = token
        .strip_prefix('\'')
        .or_else(|| token.strip_prefix('\u{2019}'))
    else {
        return false;
    };
    !rest.is_empty() && rest.chars().all(is_letter)
}

fn is_math_func_name(token: &str) -> bool {
    matches!(
        token.to_ascii_lowercase().as_str(),
        "sin" | "cos" | "tan" | "log" | "ln" | "exp" | "sqrt" | "min" | "max" | "argmax" | "argmin"
    )
}

fn glued_in_engine(engine_lower: Option<&str>, prev: &str, next: &str) -> bool {
    let Some(eng) = engine_lower else {
        return false;
    };
    let pair = format!("{}{}", prev.to_lowercase(), next.to_lowercase());
    eng.contains(&pair)
}

fn should_omit_space(
    out: &str,
    index: usize,
    prev: &str,
    next: &str,
    engine_lower: Option<&str>,
) -> bool {
    let prev_last = prev.chars().last();
    let next_first = next.chars().next();
    if is_closing_punct(next) {
        return true;
    }
    if matches!(prev_last, Some('(' | '[' | '{')) {
        return true;
    }
    if prev_last == Some('.') {
        let before_dot = out.strip_suffix('.').and_then(|s| s.chars().last());
        if before_dot.is_some_and(|c| c.is_ascii_digit())
            && next_first.is_some_and(|c| c.is_ascii_digit())
        {
            return true;
        }
        if glued_in_engine(engine_lower, prev, next) {
            return true;
        }
    }
    if matches!(next, "-" | "/")
        && prev_last.is_some_and(|c| is_letter(c) || c.is_ascii_digit())
        && glued_in_engine(engine_lower, prev, next)
    {
        return true;
    }
    if matches!(prev, "-" | "/") {
        let is_leading_bullet = index == 1 && prev == "-";
        let had_space_before = out.ends_with(&format!(" {prev}"));
        if is_leading_bullet {
            if next_first.is_some_and(|c| c.is_ascii_digit())
                && glued_in_engine(engine_lower, prev, next)
            {
                return true;
            }
        } else if !had_space_before
            && next_first.is_some_and(|c| is_letter(c) || c.is_ascii_digit())
            && glued_in_engine(engine_lower, prev, next)
        {
            return true;
        }
    }
    if (is_apostrophe(next) || is_contraction_tail(next)) && prev_last.is_some_and(is_letter) {
        return true;
    }
    if is_apostrophe(prev)
        && !out.ends_with(&format!(" {prev}"))
        && next_first.is_some_and(is_letter)
    {
        return true;
    }
    if next_first == Some('(')
        && prev_last.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && (glued_in_engine(engine_lower, prev, "(")
            || (engine_lower.is_none() && is_math_func_name(prev)))
    {
        return true;
    }
    false
}

/// Joins word tokens into a line without inserting spurious spaces around
/// punctuation, brackets, decimals, contractions, hyphens, and function calls.
fn join_tokens(tokens: &[&str], engine_text: Option<&str>) -> String {
    let engine_lower = engine_text.map(str::to_lowercase);
    let engine_ref = engine_lower.as_deref();
    let mut out = String::new();
    for (index, &token) in tokens.iter().enumerate() {
        if index > 0 && !should_omit_space(&out, index, tokens[index - 1], token, engine_ref) {
            out.push(' ');
        }
        out.push_str(token);
    }
    out
}

fn offer(alternatives: &mut Vec<String>, text: &str, line: String) {
    if !line.is_empty() && line != text && !alternatives.contains(&line) {
        alternatives.push(line);
    }
}

/// One line from its words' readings: the chosen text, a confidence under
/// [`INK_ENGINE_MAX_CONFIDENCE`], and whole-line alternatives. `engine_text`,
/// the engine's own line, is offered back first.
#[must_use]
pub fn decode_ink_words(
    words: &[InkWordReadings],
    vocabulary: &[String],
    engine_text: Option<&str>,
) -> RecognisedLine {
    let known = ink_vocabulary_words(vocabulary);
    let read: Vec<(&InkWordReadings, Chosen)> = words
        .iter()
        .filter_map(|word| choose_reading(word, &known).map(|choice| (word, choice)))
        .collect();
    if read.is_empty() {
        return RecognisedLine {
            text: engine_text.map_or("", js_trim).to_owned(),
            conf: 0.0,
            alternatives: None,
        };
    }

    let (chosen, join_offers) = apply_joins(&read, &known);
    let tokens: Vec<&str> = chosen.iter().map(|c| c.text.as_str()).collect();
    let text = join_tokens(&tokens, engine_text);
    let unsure = chosen.iter().filter(|c| !c.sure).count();
    let conf = if unsure == 0 {
        INK_ENGINE_MAX_CONFIDENCE
    } else {
        js_math::max(
            0.0,
            js_math::min(
                UNSURE_LINE_MAX,
                INK_ENGINE_MAX_CONFIDENCE - (UNSURE_PENALTY * unsure as f64) / chosen.len() as f64,
            ),
        )
    };
    let alternatives = line_alternatives(&chosen, &join_offers, &text, engine_text);
    RecognisedLine {
        text,
        conf,
        alternatives: (!alternatives.is_empty()).then_some(alternatives),
    }
}

/// The kept words after joins: a join is taken where either half is in doubt
/// or the joined word is a known term, and otherwise kept as a line to offer
/// (`(slot, joined word)`).
fn apply_joins(
    read: &[(&InkWordReadings, Chosen)],
    known: &HashSet<String>,
) -> (Vec<Chosen>, Vec<(usize, String)>) {
    let doubt = |c: &Chosen| !c.sure || c.doubted;
    let mut chosen: Vec<Chosen> = Vec::new();
    let mut join_offers: Vec<(usize, String)> = Vec::new();
    let mut index = 0;
    while index < read.len() {
        let (word, choice) = &read[index];
        let join = word.join.as_deref().map(js_trim).filter(|j| !j.is_empty());
        if let (Some(join), Some((_, next))) = (join, read.get(index + 1)) {
            if doubt(choice) || doubt(next) || known.contains(&fold(join)) {
                // The previous word's offer would swap its join into this slot.
                if join_offers.last().map(|(at, _)| *at) == chosen.len().checked_sub(1) {
                    let _ = join_offers.pop();
                }
                chosen.push(Chosen {
                    text: join.to_owned(),
                    sure: true,
                    doubted: false,
                    others: vec![format!("{} {}", choice.text, next.text)],
                });
                index += 2;
                continue;
            }
            join_offers.push((chosen.len(), join.to_owned()));
        }
        chosen.push(choice.clone());
        index += 1;
    }
    (chosen, join_offers)
}

/// Whole-line alternatives, best first: the engine's own line, the offered
/// joins, then one word swapped at a time, doubtful words first.
fn line_alternatives(
    chosen: &[Chosen],
    join_offers: &[(usize, String)],
    text: &str,
    engine_text: Option<&str>,
) -> Vec<String> {
    let mut alternatives: Vec<String> = Vec::new();
    if let Some(engine) = engine_text {
        offer(&mut alternatives, text, js_trim(engine).to_owned());
    }
    for (at, join) in join_offers {
        let tokens: Vec<&str> = chosen
            .iter()
            .enumerate()
            .filter_map(|(i, w)| match i {
                i if i == *at => Some(join.as_str()),
                i if i == at + 1 => None,
                _ => Some(w.text.as_str()),
            })
            .collect();
        offer(&mut alternatives, text, join_tokens(&tokens, engine_text));
    }
    // Doubtful words first, then left to right: the swap most likely to be the fix.
    let order: Vec<usize> = (0..chosen.len())
        .filter(|&i| !chosen[i].sure)
        .chain((0..chosen.len()).filter(|&i| chosen[i].sure))
        .collect();
    for round in 0..2 {
        if alternatives.len() >= MAX_LINE_ALTERNATIVES {
            break;
        }
        for &index in &order {
            let Some(other) = chosen[index].others.get(round) else {
                continue;
            };
            let tokens: Vec<&str> = chosen
                .iter()
                .enumerate()
                .map(|(i, w)| {
                    if i == index {
                        other.as_str()
                    } else {
                        w.text.as_str()
                    }
                })
                .collect();
            offer(&mut alternatives, text, join_tokens(&tokens, engine_text));
            if alternatives.len() >= MAX_LINE_ALTERNATIVES {
                break;
            }
        }
    }
    alternatives
}

/// One line as the Windows Ink helper returns it. `confidence` only says the
/// helper produced text or not; `words` is the evidence when it sent any.
#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize)]
pub struct HelperLine {
    /// The helper's text for the line.
    pub text: String,
    /// The helper's confidence, `1` for any produced text.
    pub confidence: f64,
    /// Each word's readings, when the helper sent them.
    #[serde(default)]
    pub words: Option<Vec<InkWordReadings>>,
    /// The helper's own whole-line alternatives.
    #[serde(default)]
    pub alternatives: Option<Vec<String>>,
}

/// A helper line as a scored line. With text and per-word readings, the readings
/// decide the text and score. Otherwise the line keeps its text, its alternatives
/// (when it has any), and the engine confidence capped under certainty: `1` is a
/// person's correction, never an engine's.
#[must_use]
pub fn helper_line(line: &HelperLine, vocabulary: &[String]) -> RecognisedLine {
    match line.words.as_deref() {
        Some(words) if !line.text.is_empty() && !words.is_empty() => {
            decode_ink_words(words, vocabulary, Some(&line.text))
        }
        _ => RecognisedLine {
            text: line.text.clone(),
            conf: capped_engine_confidence(map_ink_confidence(line.confidence, 1.0)),
            alternatives: line.alternatives.clone().filter(|a| !a.is_empty()),
        },
    }
}

#[cfg(test)]
#[path = "decode_tests.rs"]
mod tests;
