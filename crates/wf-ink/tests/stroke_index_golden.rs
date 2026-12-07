//! The R-tree port against `flatbush` 4.6.2, the library it replaced
//! (`fixtures/stroke_index.golden.json`). The boxes are regenerated here from
//! the same Park-Miller sequence; each query's results are kept as a count, an
//! FNV-1a hash of the comma-joined indices, and the first 24 in order.

#![allow(clippy::expect_used, clippy::panic, clippy::cast_possible_truncation)]

use serde_json::Value;
use wf_ink::stroke_index::PackedRTree;

fn golden() -> Value {
    serde_json::from_str(include_str!("fixtures/stroke_index.golden.json")).expect("golden parses")
}

/// The fixture script's Park-Miller generator, in doubles as JS ran it.
struct Lcg(f64);

impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = (self.0 * 16807.0) % 2_147_483_647.0;
        self.0 / 2_147_483_647.0
    }
}

/// The fixture script's `boxesFor`.
fn boxes_for(kind: &str, n: usize, seed: f64) -> Vec<f64> {
    let mut r = Lcg(seed);
    let mut out = Vec::with_capacity(n * 4);
    for i in 0..n {
        let mut x = (r.next() * 200_000.0).floor() / 100.0;
        let mut y = (r.next() * 300_000.0).floor() / 100.0;
        let mut w = (r.next() * 5000.0).floor() / 100.0;
        let mut h = (r.next() * 5000.0).floor() / 100.0;
        match kind {
            "dupes" => {
                x = 500.0 + (i % 3) as f64;
                y = 700.0;
            }
            "line" => {
                y = 1000.0;
                h = 0.0;
            }
            "points" => {
                w = 0.0;
                h = 0.0;
            }
            _ => {}
        }
        out.extend([x, y, x + w, y + h]);
    }
    out
}

fn fnv(values: &[u32]) -> String {
    let joined = values
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for unit in joined.encode_utf16() {
        hash ^= u64::from(unit);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

#[test]
fn search_matches_flatbush_in_order() {
    let g = golden();
    let mut failures = Vec::new();
    let mut total = 0;
    for case in g["cases"].as_array().expect("cases") {
        let kind = case["kind"].as_str().expect("kind");
        let n = case["n"].as_u64().expect("n") as usize;
        let seed = case["seed"].as_f64().expect("seed");
        let tree = PackedRTree::new(&boxes_for(kind, n, seed)).expect("tree");
        for result in case["results"].as_array().expect("results") {
            total += 1;
            let q: Vec<f64> = result["query"]
                .as_array()
                .expect("query")
                .iter()
                .map(|v| v.as_f64().expect("number"))
                .collect();
            let found = tree.search([q[0], q[1], q[2], q[3]]);
            let head: Vec<u32> = result["head"]
                .as_array()
                .expect("head")
                .iter()
                .map(|v| v.as_u64().expect("index") as u32)
                .collect();
            let count = result["count"].as_u64().expect("count") as usize;
            let hash = result["hash"].as_str().expect("hash");
            if found.len() != count
                || fnv(&found) != hash
                || found[..head.len().min(found.len())] != head[..]
            {
                failures.push(format!(
                    "{kind} n={n} query {q:?}: {} results (want {count}), head {:?} (want {head:?})",
                    found.len(),
                    &found[..found.len().min(8)]
                ));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {total} differ:\n{}",
        failures.len(),
        failures
            .iter()
            .take(8)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}
