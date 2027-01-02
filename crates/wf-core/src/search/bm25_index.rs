//! BM25+ inverted index over the search fields, replacing the MiniSearch v7 engine that ran in
//! TS. Same tokenizer, same scoring (k1 1.2, b 0.7, d 0.5) and the same exact, prefix and fuzzy
//! term weights, so rankings carry over.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Bound;
use std::sync::Arc;

use indexmap::{IndexMap, IndexSet};

use super::js_text::utf16_len;
use super::search_settings::FieldBoosts;
use super::search_tuning::MIN_PREFIX_LENGTH;
use super::tokenizer::{TokenizerOptions, index_terms};

/// Number of indexed fields, in `SEARCH_FIELDS` order: title, aliases, headings, tags, path, body.
pub const FIELD_COUNT: usize = 6;

const K1: f64 = 1.2;
const B: f64 = 0.7;
const D: f64 = 0.5;
/// MiniSearch's default prefix and fuzzy weights, and its cap on a relative fuzzy distance.
const PREFIX_WEIGHT: f64 = 0.375;
const FUZZY_WEIGHT: f64 = 0.45;
const MAX_FUZZY: f64 = 6.0;

/// The tokenizer index and query share (TS `TOKENIZER_OPTIONS`).
pub const INDEX_TOKENIZER: TokenizerOptions = TokenizerOptions {
    fold_diacritics: true,
    fold_arabic_diacritics: false,
    split_camel_case: true,
    tokenize_urls: true,
};

/// How one query is matched and weighted.
pub struct SearchParams<'a> {
    /// Per-field boosts.
    pub boosts: &'a FieldBoosts,
    /// Whether terms of at least `MIN_PREFIX_LENGTH` UTF-16 units also match as prefixes.
    pub prefix: bool,
    /// Fuzziness per query term: below 1 a fraction of its length, else an edit count; 0 is off.
    pub fuzzy: &'a dyn Fn(&str) -> f64,
    /// Document boost by id; 0 drops the document.
    pub doc_boost: &'a dyn Fn(&str) -> f64,
}

/// One ranked document, as MiniSearch reported it.
#[derive(Clone, Debug)]
pub struct Ranked {
    /// Document id.
    pub id: String,
    /// BM25+ score, weighted and multiplied by the number of matched query terms.
    pub score: f64,
    /// Index terms that matched the document.
    pub terms: Vec<String>,
    /// Query terms that produced the match.
    pub query_terms: Vec<String>,
}

#[derive(Clone, Copy)]
struct Posting {
    doc: u32,
    /// Low 3 bits = field index (`FIELD_COUNT == 6 < 8`), high 29 bits = term frequency.
    field_tf: u32,
}

impl Posting {
    const FIELD_MASK: u32 = 0b111;
    const MAX_TF: u32 = 0x1FFF_FFFF;

    #[inline]
    fn new(doc: usize, field: usize, tf: u32) -> Self {
        let doc = u32::try_from(doc).unwrap_or(u32::MAX);
        let field = u32::try_from(field).unwrap_or(0) & Self::FIELD_MASK;
        let tf = tf.min(Self::MAX_TF);
        Self {
            doc,
            field_tf: (tf << 3) | field,
        }
    }

    #[inline]
    fn doc(self) -> usize {
        self.doc as usize
    }

    #[inline]
    fn field(self) -> usize {
        (self.field_tf & Self::FIELD_MASK) as usize
    }

    #[inline]
    fn tf(self) -> u32 {
        self.field_tf >> 3
    }
}

struct TermSlot {
    name: Arc<str>,
    postings: Vec<Posting>,
}

struct DocEntry {
    id: String,
    lengths: [usize; FIELD_COUNT],
    terms: Vec<usize>,
}

#[derive(Default)]
struct Hit {
    score: f64,
    terms: Vec<String>,
    query_terms: Vec<String>,
}

/// Per-query state: the running hits and the document boosts looked up so far.
#[derive(Default)]
struct Scoring {
    hits: IndexMap<usize, Hit>,
    boosts: HashMap<usize, f64>,
}

/// Terms to postings, with per-field lengths for BM25+. Term and document slots are recycled
/// through free lists, so churn does not grow them.
#[derive(Default)]
pub struct Bm25Index {
    vocab: BTreeMap<Arc<str>, usize>,
    terms: Vec<TermSlot>,
    free_terms: Vec<usize>,
    docs: Vec<Option<DocEntry>>,
    free_docs: Vec<usize>,
    ids: HashMap<String, usize>,
    length_sums: [usize; FIELD_COUNT],
}

impl Bm25Index {
    /// An empty index.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of indexed documents.
    #[must_use]
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    /// Whether no document is indexed.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// Drop every document.
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// Index `fields` (in `SEARCH_FIELDS` order) under `id`, replacing any earlier version.
    pub fn put(&mut self, id: &str, fields: &[&str; FIELD_COUNT]) {
        self.remove(id);
        let doc = match self.free_docs.pop() {
            Some(slot) => slot,
            None => {
                self.docs.push(None);
                self.docs.len() - 1
            }
        };
        let mut lengths = [0; FIELD_COUNT];
        let mut doc_terms: IndexSet<usize> = IndexSet::new();
        for (field, text) in fields.iter().enumerate() {
            let terms = index_terms(text, &INDEX_TOKENIZER);
            let mut has_empty = false;
            let mut counts: IndexMap<&str, u32> = IndexMap::new();
            for term in &terms {
                if term.is_empty() {
                    has_empty = true;
                } else {
                    *counts.entry(term.as_str()).or_insert(0) += 1;
                }
            }
            // MiniSearch's field length: distinct tokens, empty ones included.
            lengths[field] = counts.len() + usize::from(has_empty);
            for (term, tf) in counts {
                let slot = self.term_slot(term);
                self.terms[slot].postings.push(Posting::new(doc, field, tf));
                let _ = doc_terms.insert(slot);
            }
            self.length_sums[field] += lengths[field];
        }
        self.docs[doc] = Some(DocEntry {
            id: id.to_owned(),
            lengths,
            terms: doc_terms.into_iter().collect(),
        });
        let _ = self.ids.insert(id.to_owned(), doc);
    }

    /// Remove by id; unknown ids are ignored.
    pub fn remove(&mut self, id: &str) {
        let Some(doc) = self.ids.remove(id) else {
            return;
        };
        let Some(entry) = self.docs[doc].take() else {
            return;
        };
        for (sum, length) in self.length_sums.iter_mut().zip(entry.lengths) {
            *sum -= length;
        }
        for slot in entry.terms {
            let term = &mut self.terms[slot];
            term.postings.retain(|posting| posting.doc() != doc);
            if term.postings.is_empty() {
                let _ = self.vocab.remove(term.name.as_ref());
                term.name = Arc::from("");
                self.free_terms.push(slot);
            }
        }
        self.free_docs.push(doc);
    }

    /// Rank every document matching any term of `text`, best first; ties keep match order.
    #[must_use]
    pub fn search(&self, text: &str, params: &SearchParams<'_>) -> Vec<Ranked> {
        let mut seen = HashSet::new();
        let mut scoring = Scoring::default();
        for term in index_terms(text, &INDEX_TOKENIZER) {
            if !term.is_empty() && seen.insert(term.clone()) {
                self.match_term(&term, params, &mut scoring);
            }
        }
        let mut ranked: Vec<Ranked> = scoring
            .hits
            .into_iter()
            .filter_map(|(doc, hit)| {
                let id = self.docs[doc].as_ref()?.id.clone();
                let quality = hit.query_terms.len().max(1) as f64;
                Some(Ranked {
                    id,
                    score: hit.score * quality,
                    terms: hit.terms,
                    query_terms: hit.query_terms,
                })
            })
            .collect();
        ranked.sort_by(|a, b| b.score.total_cmp(&a.score));
        ranked
    }

    /// The slot for `term`, allocating one when the term is new.
    fn term_slot(&mut self, term: &str) -> usize {
        if let Some(&slot) = self.vocab.get(term) {
            return slot;
        }
        let shared: Arc<str> = Arc::from(term);
        let fresh = TermSlot {
            name: Arc::clone(&shared),
            postings: Vec::new(),
        };
        let slot = if let Some(slot) = self.free_terms.pop() {
            self.terms[slot] = fresh;
            slot
        } else {
            self.terms.push(fresh);
            self.terms.len() - 1
        };
        let _ = self.vocab.insert(shared, slot);
        slot
    }

    /// Exact, then prefix, then fuzzy matches of one query term. A term reached by prefix is
    /// not scored again as a fuzzy match.
    fn match_term(&self, query: &str, params: &SearchParams<'_>, scoring: &mut Scoring) {
        let query_len = utf16_len(query);
        if let Some(&slot) = self.vocab.get(query) {
            self.score_term(query, slot, 1.0, params, scoring);
        }
        let mut prefixed: HashSet<usize> = HashSet::new();
        let min_prefix = usize::try_from(MIN_PREFIX_LENGTH).unwrap_or(usize::MAX);
        if params.prefix && query_len >= min_prefix {
            let after = (Bound::Excluded(query), Bound::Unbounded);
            for (term, &slot) in self
                .vocab
                .range::<str, _>(after)
                .take_while(|(term, _)| term.starts_with(query))
            {
                let matched = utf16_len(term) as f64;
                let distance = matched - query_len as f64;
                let weight = PREFIX_WEIGHT * matched / (matched + 0.3 * distance);
                self.score_term(query, slot, weight, params, scoring);
                let _ = prefixed.insert(slot);
            }
        }
        let max_edits = max_edits((params.fuzzy)(query), query_len);
        if max_edits == 0 {
            return;
        }
        for (slot, distance) in self.fuzzy_matches(query, max_edits) {
            if distance == 0 || prefixed.contains(&slot) {
                continue;
            }
            let matched = utf16_len(&self.terms[slot].name) as f64;
            let weight = FUZZY_WEIGHT * matched / (matched + distance as f64);
            self.score_term(query, slot, weight, params, scoring);
        }
    }

    /// Every indexed term within `max_edits` UTF-16 edits of `query`, with its distance.
    fn fuzzy_matches(&self, query: &str, max_edits: usize) -> Vec<(usize, usize)> {
        let query: Vec<u16> = query.encode_utf16().collect();
        let mut units: Vec<u16> = Vec::new();
        let mut prev: Vec<usize> = Vec::new();
        let mut cur: Vec<usize> = Vec::new();
        let mut out = Vec::new();
        for (term, &slot) in &self.vocab {
            if utf16_len(term).abs_diff(query.len()) > max_edits {
                continue;
            }
            units.clear();
            units.extend(term.encode_utf16());
            if let Some(distance) =
                bounded_levenshtein(&query, &units, max_edits, &mut prev, &mut cur)
            {
                out.push((slot, distance));
            }
        }
        out
    }

    /// Add one derived term's BM25+ score, per field, to every document holding it.
    fn score_term(
        &self,
        query: &str,
        slot: usize,
        weight: f64,
        params: &SearchParams<'_>,
        scoring: &mut Scoring,
    ) {
        let term = &self.terms[slot];
        let total = self.len() as f64;
        let mut matching = [0_u32; FIELD_COUNT];
        for posting in &term.postings {
            matching[posting.field()] += 1;
        }
        let mut idf = [0.0; FIELD_COUNT];
        let mut avg = [0.0; FIELD_COUNT];
        for field in 0..FIELD_COUNT {
            let n = f64::from(matching[field]);
            idf[field] = (1.0 + (total - n + 0.5) / (n + 0.5)).ln();
            avg[field] = self.length_sums[field] as f64 / total;
        }
        for posting in &term.postings {
            let doc = posting.doc();
            let field = posting.field();
            let Some(entry) = self.docs[doc].as_ref() else {
                continue;
            };
            let doc_boost = *scoring
                .boosts
                .entry(doc)
                .or_insert_with(|| (params.doc_boost)(&entry.id));
            if doc_boost == 0.0 || doc_boost.is_nan() {
                continue;
            }
            let length = entry.lengths[field] as f64;
            let tf = f64::from(posting.tf());
            let raw = idf[field]
                * (D + tf * (K1 + 1.0) / (tf + K1 * (1.0 - B + B * length / avg[field])));
            let field_boost = field_boost(params.boosts, field);
            let hit = scoring.hits.entry(doc).or_default();
            hit.score += weight * field_boost * doc_boost * raw;
            push_unique(&mut hit.terms, &term.name);
            push_unique(&mut hit.query_terms, query);
        }
    }
}

/// The boost of field `index` in `SEARCH_FIELDS` order. MiniSearch read a 0 boost as 1.
fn field_boost(boosts: &FieldBoosts, index: usize) -> f64 {
    let boost = match index {
        0 => boosts.title,
        1 => boosts.aliases,
        2 => boosts.headings,
        3 => boosts.tags,
        4 => boosts.path,
        _ => boosts.body,
    };
    if boost == 0.0 || boost.is_nan() {
        1.0
    } else {
        boost
    }
}

/// MiniSearch's edit budget: below 1 a fraction of the length (rounded, at most 6), else the
/// count itself; fractional counts round down.
fn max_edits(fuzzy: f64, len: usize) -> usize {
    if fuzzy.is_nan() || fuzzy <= 0.0 {
        return 0;
    }
    let budget = if fuzzy < 1.0 {
        (len as f64 * fuzzy).round().min(MAX_FUZZY)
    } else {
        fuzzy
    };
    let mut edits = 0;
    while edits < 64 && (edits + 1) as f64 <= budget {
        edits += 1;
    }
    edits
}

/// Levenshtein distance between `a` and `b`, or `None` once it must exceed `max`.
fn bounded_levenshtein(
    a: &[u16],
    b: &[u16],
    max: usize,
    prev: &mut Vec<usize>,
    cur: &mut Vec<usize>,
) -> Option<usize> {
    if a.len().abs_diff(b.len()) > max {
        return None;
    }
    if a.is_empty() {
        return Some(b.len());
    }
    if b.is_empty() {
        return Some(a.len());
    }
    if max == 0 {
        return (a == b).then_some(0);
    }
    let b_len = b.len();
    prev.clear();
    prev.extend(0..=b_len);
    cur.resize(b_len + 1, 0);
    for (i, &ca) in a.iter().enumerate() {
        let j_start = i.saturating_sub(max);
        let j_end = (i + max).min(b_len - 1);
        cur[j_start] = if j_start == 0 { i + 1 } else { max + 1 };
        let mut row_min = cur[j_start];
        for j in j_start..=j_end {
            let cost = usize::from(ca != b[j]);
            let up = if j < i + max {
                prev[j + 1] + 1
            } else {
                max + 1
            };
            let val = (prev[j] + cost).min(up).min(cur[j] + 1);
            cur[j + 1] = val;
            row_min = row_min.min(val);
        }
        if row_min > max {
            return None;
        }
        std::mem::swap(prev, cur);
    }
    let distance = prev[b_len];
    (distance <= max).then_some(distance)
}

fn push_unique(list: &mut Vec<String>, value: &str) {
    if !list.iter().any(|held| held == value) {
        list.push(value.to_owned());
    }
}

#[cfg(test)]
mod tests {
    use crate::search::minisearch_doc::{DocRecord, DocStore, SearchHit, SearchOptions};
    use crate::search::query::{SearchKind, parse_query};

    const NOW: f64 = 1_800_000_000_000.0;
    const AUTO: SearchOptions = SearchOptions {
        prefix: true,
        fuzzy: None,
        excerpt_units: None,
    };

    fn doc(id: &str, title: &str, body: &str) -> DocRecord {
        DocRecord {
            id: id.to_owned(),
            kind: SearchKind::Note,
            entity_id: id.to_owned(),
            title: title.to_owned(),
            aliases: None,
            headings: None,
            href: format!("/{id}"),
            updated_at: None,
            degree: None,
            path: None,
            tags: None,
            body: Some(body.to_owned()),
            page: None,
            updated_ms: None,
        }
    }

    fn store_of(docs: Vec<DocRecord>) -> DocStore {
        let mut store = DocStore::new();
        for record in docs {
            store.put(record);
        }
        store
    }

    fn search(store: &DocStore, query: &str, options: SearchOptions) -> Vec<SearchHit> {
        store
            .search(&parse_query(query), None, 30, NOW, options)
            .unwrap_or_default()
    }

    fn ids(hits: &[SearchHit]) -> Vec<&str> {
        hits.iter().map(|hit| hit.id.as_str()).collect()
    }

    fn corpus() -> DocStore {
        store_of(vec![
            doc("a", "Neural networks", "deep learning basics"),
            doc("b", "Cooking", "pasta and sauce"),
        ])
    }

    #[test]
    fn exact_term_matches() {
        let hits = search(&corpus(), "pasta", AUTO);
        assert_eq!(ids(&hits), ["b"]);
        assert_eq!(
            hits.first().map(|hit| hit.terms.clone()),
            Some(vec!["pasta".to_owned()])
        );
    }

    #[test]
    fn prefix_matches_only_when_enabled() {
        assert_eq!(ids(&search(&corpus(), "neur", AUTO)), ["a"]);
        let off = SearchOptions {
            prefix: false,
            fuzzy: Some(0.0),
            excerpt_units: None,
        };
        assert!(search(&corpus(), "neur", off).is_empty());
    }

    #[test]
    fn fuzzy_matches_one_edit() {
        let hits = search(&corpus(), "neurel", AUTO);
        assert_eq!(ids(&hits), ["a"]);
        assert_eq!(
            hits.first().map(|hit| hit.terms.clone()),
            Some(vec!["neural".to_owned()])
        );
    }

    #[test]
    fn transposition_is_found_by_the_retry() {
        // "nerual" is two edits from "neural": the first pass allows one, the retry two.
        assert_eq!(ids(&search(&corpus(), "nerual", AUTO)), ["a"]);
        let no_retry = SearchOptions {
            fuzzy: Some(0.2),
            ..AUTO
        };
        assert!(search(&corpus(), "nerual", no_retry).is_empty());
    }

    #[test]
    fn title_outranks_body() {
        let store = store_of(vec![
            doc("body", "Other", "graph theory"),
            doc("title", "Graph", "other theory"),
        ]);
        assert_eq!(ids(&search(&store, "graph", AUTO)), ["title", "body"]);
    }

    #[test]
    fn more_matched_terms_rank_higher() {
        let store = store_of(vec![
            doc("one", "Graph", ""),
            doc("two", "Graph neural", ""),
        ]);
        assert_eq!(ids(&search(&store, "graph neural", AUTO)), ["two", "one"]);
    }

    #[test]
    fn put_replaces_and_remove_forgets() {
        let mut store = corpus();
        store.put(doc("b", "Baking", "bread"));
        assert!(search(&store, "pasta", AUTO).is_empty());
        assert_eq!(ids(&search(&store, "bread", AUTO)), ["b"]);
        store.remove("b");
        assert!(search(&store, "bread", AUTO).is_empty());
        store.put(doc("c", "Bread again", ""));
        assert_eq!(ids(&search(&store, "bread", AUTO)), ["c"]);
        store.clear();
        assert!(search(&store, "neural", AUTO).is_empty());
    }

    #[test]
    fn degree_and_recency_break_ties() {
        let mut linked = doc("linked", "Topic", "");
        linked.degree = Some(50.0);
        let store = store_of(vec![doc("plain", "Topic", ""), linked]);
        assert_eq!(ids(&search(&store, "topic", AUTO)), ["linked", "plain"]);

        let mut recent = doc("recent", "Topic", "");
        recent.updated_at = Some("2027-01-15T00:00:00.000Z".to_owned());
        let store = store_of(vec![doc("old", "Topic", ""), recent]);
        assert_eq!(ids(&search(&store, "topic", AUTO)), ["recent", "old"]);
    }

    #[test]
    fn filter_only_query_lists_matching_kind() {
        let mut paper = doc("p", "Some paper", "");
        paper.kind = SearchKind::Paper;
        let store = store_of(vec![doc("n", "A note", ""), paper]);
        assert_eq!(ids(&search(&store, "kind:paper", AUTO)), ["p"]);
        assert_eq!(
            ids(&search(&store, "paper kind:note", AUTO)),
            Vec::<&str>::new()
        );
    }

    #[test]
    fn empty_query_finds_nothing() {
        assert!(search(&corpus(), "", AUTO).is_empty());
        assert!(search(&corpus(), "   ", AUTO).is_empty());
    }

    #[test]
    fn excerpts_are_built_when_asked() {
        let options = SearchOptions {
            excerpt_units: Some(1 << 16),
            ..AUTO
        };
        let hits = search(&corpus(), "pasta", options);
        assert!(hits.first().is_some_and(|hit| hit.excerpt.is_some()));
    }
}
