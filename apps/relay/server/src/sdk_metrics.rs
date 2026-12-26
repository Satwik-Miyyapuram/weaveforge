//! The SDK metrics routes: `POST` stores a batch of points, `DELETE` drops one run's curves.
//! Port of `apps/web/src/app/api/sdk/metrics/{route,ingest,limits}.ts`.
#![allow(
    clippy::result_large_err,
    reason = "handlers return an early axum Response as the error"
)]

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Uri};
use axum::response::Response;
use serde_json::{Value, json};
use wf_core::experiments::plan_series_ingest;
use wf_core::sync::instant::format_instant;

use crate::postgrest::{UserDb, eq, in_list};
use crate::routes::AppState;
use crate::safe_error::log_line;
use crate::sdk::{
    bad_json, caller, db_failure, error_response, json_response, parse_body, query_param, user_db,
};

/// Most points one request may carry.
pub const MAX_POINTS_PER_REQUEST: usize = 5000;
/// Most distinct `(experiment, metric)` series one request may carry.
pub const MAX_SERIES_PER_REQUEST: usize = 200;
/// Maximum `or=(...)` clauses per stale-tip DELETE request.
const MAX_DELETE_CLAUSES_PER_BATCH: usize = 20;
/// Maximum URL-encoded byte length of the `or=(...)` query value per stale-tip DELETE.
const MAX_DELETE_QUERY_BYTES: usize = 3500;

/// Rows to insert and stale tips to clear, from one batch.
struct Batch {
    rows: Vec<Value>,
    stale_tips: Vec<StaleTip>,
}

/// An off-grid tip left by an earlier batch, one per series at most.
struct StaleTip {
    experiment_id: String,
    metric: String,
    step: f64,
}

/// Stores one batch of points, downsampled per series (the body of `POST`).
pub async fn metrics_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let user = match caller(&state, &headers).await {
        Ok(user) => user,
        Err(response) => return response,
    };
    let db = user_db(&state, &user);
    if crate::sdk_inbox::enabled() {
        return crate::sdk_inbox::enqueue(&db, "metrics", parse_body(&body)).await;
    }
    ingest_metrics(&db, parse_body(&body), now_ms()).await
}

/// Drops one run's stored curves, so a run re-used by key starts empty.
pub async fn metrics_delete(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    let user = match caller(&state, &headers).await {
        Ok(user) => user,
        Err(response) => return response,
    };
    let Some(experiment_id) = query_param(&uri, "experiment_id") else {
        return error_response(400, "Missing experiment_id.");
    };
    let db = user_db(&state, &user);
    for table in ["experiment_metric_points", "experiment_metric_chunks"] {
        if let Err(err) = db
            .delete(table, &[("experiment_id", eq(&experiment_id))])
            .await
        {
            return db_failure(&err, "sdk-metrics");
        }
    }
    json_response(200, &json!({"ok": true}))
}

/// Validate, downsample and store one SDK metrics batch.
pub async fn ingest_metrics(db: &UserDb<'_>, body: Option<Value>, now_ms: i64) -> Response {
    let points = match validate(body) {
        Ok(points) => points,
        Err(response) => return response,
    };
    if points.is_empty() {
        return json_response(200, &json!({"ok": true}));
    }
    let received = points.len();
    let ids = experiment_ids(&points);
    let batch = match plan_batch(db, points).await {
        Ok(batch) => batch,
        Err(response) => return response,
    };
    let stored = batch.rows.len();
    if stored > 0
        && let Err(err) = db
            .insert("experiment_metrics", &Value::Array(batch.rows))
            .await
    {
        return db_failure(&err, "sdk-metrics");
    }
    // After the insert, so a failed insert leaves the stored curve untouched.
    delete_stale_tips(db, &batch.stale_tips).await;
    if !ids.is_empty() {
        // Heartbeat: metric streams keep the run alive; revive wrongly-abandoned live SDK runs.
        let query = [
            ("id", in_list(&ids)),
            ("status", "in.(\"running\",\"abandoned\")".to_string()),
        ];
        let patch = json!({"started_at": format_instant(now_ms), "status": "running"});
        // A failed heartbeat must not fail a batch that is already stored, but it is logged.
        if let Err(err) = db.update("experiments", &query, &patch).await {
            eprintln!("{}", log_line(&err, "sdk-metrics heartbeat"));
        }
    }
    json_response(
        200,
        &json!({"ok": true, "received": received, "stored": stored}),
    )
}

/// Removes superseded off-grid tips. One tip uses a plain filter; multiple tips are
/// chunked into bounded PostgREST `or=(and(...),...)` DELETEs so long metric names
/// never exceed URL length limits.
async fn delete_stale_tips(db: &UserDb<'_>, tips: &[StaleTip]) {
    match tips {
        [] => {}
        [tip] => {
            let query = [
                ("experiment_id", eq(&tip.experiment_id)),
                ("metric", eq(&tip.metric)),
                ("step", eq(&tip.step.to_string())),
            ];
            if let Err(err) = db.delete("experiment_metrics", &query).await {
                eprintln!(
                    "{}",
                    log_line(
                        &err,
                        &format!("sdk-metrics stale tip delete, step {}", tip.step)
                    )
                );
            }
        }
        many => {
            let batches = stale_tip_delete_batches(many);
            for (batch_idx, or_filter) in batches.iter().enumerate() {
                let query = [("or", or_filter.clone())];
                if let Err(err) = db.delete("experiment_metrics", &query).await {
                    eprintln!(
                        "{}",
                        log_line(
                            &err,
                            &format!(
                                "sdk-metrics stale tip batch delete ({}/{}, {} tips total)",
                                batch_idx + 1,
                                batches.len(),
                                many.len()
                            )
                        )
                    );
                }
            }
        }
    }
}

/// Formats stale tips into PostgREST `or=(...)` filter values, each bounded by
/// `MAX_DELETE_CLAUSES_PER_BATCH` clauses and `MAX_DELETE_QUERY_BYTES` encoded bytes.
fn stale_tip_delete_batches(tips: &[StaleTip]) -> Vec<String> {
    let mut batches = Vec::new();
    let mut current: Vec<String> = Vec::new();
    // `or=(` + `)` encoded is 2 * 3 = 6 bytes for `(` and `)`.
    let mut current_encoded_bytes: usize = 6;
    for tip in tips {
        let clause = format!(
            "and(experiment_id.eq.{},metric.eq.{},step.eq.{})",
            quote_filter(&tip.experiment_id),
            quote_filter(&tip.metric),
            tip.step
        );
        // Comma separator `,` encodes to `%2C` (3 bytes).
        let sep_bytes = if current.is_empty() { 0 } else { 3 };
        let clause_bytes = url_encoded_len(&clause);
        if !current.is_empty()
            && (current.len() >= MAX_DELETE_CLAUSES_PER_BATCH
                || current_encoded_bytes + sep_bytes + clause_bytes > MAX_DELETE_QUERY_BYTES)
        {
            batches.push(format!("({})", current.join(",")));
            current.clear();
            current_encoded_bytes = 6;
        }
        if !current.is_empty() {
            current_encoded_bytes += 3;
        }
        current_encoded_bytes += clause_bytes;
        current.push(clause);
    }
    if !current.is_empty() {
        batches.push(format!("({})", current.join(",")));
    }
    batches
}

/// Byte length of `value` after `application/x-www-form-urlencoded` percent-encoding.
fn url_encoded_len(value: &str) -> usize {
    value
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'*' | b' ') {
                1
            } else {
                3
            }
        })
        .sum()
}

/// Double-quoted PostgREST value for composite `or=(and(...))` filters.
fn quote_filter(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

/// Checks the body shape and the point count, and hands back the points.
fn validate(body: Option<Value>) -> Result<Vec<Value>, Response> {
    let Some(body) = body else {
        return Err(bad_json());
    };
    let Some(Value::Array(points)) = take_points(body) else {
        return Err(error_response(400, "Body must be { points: [...] }."));
    };
    if points.len() > MAX_POINTS_PER_REQUEST {
        return Err(error_response(
            400,
            &format!("At most {MAX_POINTS_PER_REQUEST} points per request."),
        ));
    }
    // Each point is read as an object later; anything else would be a client mistake.
    if !points.iter().all(Value::is_object) {
        return Err(error_response(400, "Every point must be an object."));
    }
    Ok(points)
}

fn take_points(body: Value) -> Option<Value> {
    match body {
        Value::Object(mut map) => map.remove("points"),
        _ => None,
    }
}

/// The distinct non-empty experiment ids in a batch, in first-seen order.
fn experiment_ids(points: &[Value]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for id in points
        .iter()
        .filter_map(|p| p.get("experiment_id").and_then(Value::as_str))
    {
        let id = id.trim();
        if !id.is_empty() && seen.insert(id) {
            ids.push(id.to_string());
        }
    }
    ids
}

/// Groups the points by series, refusing a batch that spans too many.
fn group_by_series(points: Vec<Value>) -> Result<Vec<Vec<Value>>, Response> {
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut groups: Vec<Vec<Value>> = Vec::new();
    for point in points {
        // NUL separates the two parts: a metric name is free text, a run id is not.
        let key = format!(
            "{}\u{0}{}",
            js_string(point.get("experiment_id")),
            js_string(point.get("metric"))
        );
        let next = groups.len();
        let i = *index.entry(key).or_insert(next);
        if i == next {
            groups.push(Vec::new());
        }
        groups[i].push(point);
    }
    if groups.len() > MAX_SERIES_PER_REQUEST {
        return Err(error_response(
            400,
            &format!("At most {MAX_SERIES_PER_REQUEST} distinct series per request."),
        ));
    }
    Ok(groups)
}

/// Validated series ready for downsampling against its highest stored step.
struct AttributedSeries {
    experiment_id: String,
    metric: String,
    points: Vec<Value>,
    steps: Vec<f64>,
}

async fn plan_batch(db: &UserDb<'_>, points: Vec<Value>) -> Result<Batch, Response> {
    let mut batch = Batch {
        rows: Vec::new(),
        stale_tips: Vec::new(),
    };
    let mut attributed = Vec::new();
    for series in group_by_series(points)? {
        let Some(first) = series.first() else {
            continue;
        };
        // Unattributed points cannot be grouped into a series, so they pass through unchanged.
        if !is_truthy(first.get("experiment_id")) || !is_truthy(first.get("metric")) {
            batch.rows.extend(series);
            continue;
        }
        let experiment_id = js_string(first.get("experiment_id"));
        let metric = js_string(first.get("metric"));
        let steps = read_steps(&series)?;
        attributed.push(AttributedSeries {
            experiment_id,
            metric,
            points: series,
            steps,
        });
    }
    let stored_steps = highest_stored_steps(db, &attributed).await?;
    for series in attributed {
        let stored = stored_steps
            .get(&(series.experiment_id.clone(), series.metric.clone()))
            .copied();
        plan_attributed_series(series, stored, &mut batch);
    }
    Ok(batch)
}

/// Downsamples one series against its stored tip and adds the kept points to `batch`.
fn plan_attributed_series(series: AttributedSeries, stored: Option<f64>, batch: &mut Batch) {
    let decision = plan_series_ingest(&series.steps, stored);
    for i in decision.keep {
        if let (Some(point), Some(&step)) = (series.points.get(i), series.steps.get(i)) {
            let mut row = point.clone();
            row["step"] = js_number_value(step);
            batch.rows.push(row);
        }
    }
    if let Some(step) = decision.superseded_tip_step {
        batch.stale_tips.push(StaleTip {
            experiment_id: series.experiment_id,
            metric: series.metric,
            step,
        });
    }
}

/// Fetches the highest stored step for every attributed series in a single Postgres
/// RPC (`highest_stored_metric_steps`), avoiding full-history downloads.
async fn highest_stored_steps(
    db: &UserDb<'_>,
    series: &[AttributedSeries],
) -> Result<HashMap<(String, String), f64>, Response> {
    let mut out = HashMap::new();
    if series.is_empty() {
        return Ok(out);
    }
    let (exp_ids, metrics) = unique_series_pairs(series);
    let args = json!({
        "p_experiment_ids": exp_ids,
        "p_metrics": metrics,
    });
    let reply = db
        .rpc("highest_stored_metric_steps", &args)
        .await
        .map_err(|err| db_failure(&err, "sdk-metrics"))?;
    let Some(rows) = reply.as_array() else {
        return Ok(out);
    };
    for row in rows {
        let Some(exp_id) = row.get("experiment_id").and_then(Value::as_str) else {
            continue;
        };
        let Some(metric) = row.get("metric").and_then(Value::as_str) else {
            continue;
        };
        let step = js_number(row.get("max_step"));
        if !step.is_finite() {
            continue;
        }
        let key = (exp_id.to_owned(), metric.to_owned());
        let entry = out.entry(key).or_insert(step);
        if step > *entry {
            *entry = step;
        }
    }
    Ok(out)
}

/// Distinct `(experiment_id, metric)` pairs in first-seen order as parallel vectors.
fn unique_series_pairs(series: &[AttributedSeries]) -> (Vec<&str>, Vec<&str>) {
    let mut seen = HashSet::new();
    let mut exp_ids = Vec::with_capacity(series.len());
    let mut metrics = Vec::with_capacity(series.len());
    for entry in series {
        let pair = (entry.experiment_id.as_str(), entry.metric.as_str());
        if seen.insert(pair) {
            exp_ids.push(pair.0);
            metrics.push(pair.1);
        }
    }
    (exp_ids, metrics)
}

/// Each point's step as a number; a step that is not finite is refused.
fn read_steps(series: &[Value]) -> Result<Vec<f64>, Response> {
    let mut steps = Vec::with_capacity(series.len());
    for point in series {
        let step = js_number(point.get("step"));
        if !step.is_finite() {
            let text = json_text(point.get("step"));
            return Err(error_response(
                400,
                &format!("Point step must be a finite number, got {text}."),
            ));
        }
        steps.push(step);
    }
    Ok(steps)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

/// JS `String(x ?? "")` for a field read off a point.
fn js_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

/// JS `Number(x ?? 0)` for a step; text that is not a number becomes NaN.
fn js_number(value: Option<&Value>) -> f64 {
    match value {
        None | Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => {
            let text = s.trim();
            if text.is_empty() {
                0.0
            } else {
                js_string_number(text)
            }
        }
        Some(_) => f64::NAN,
    }
}

/// JS `Number(text)` for trimmed, non-empty text: decimal, `Infinity`, and
/// unsigned `0x`/`0o`/`0b` integers. Anything else is NaN.
fn js_string_number(text: &str) -> f64 {
    let radix = match text.get(..2) {
        Some("0x" | "0X") => 16,
        Some("0o" | "0O") => 8,
        Some("0b" | "0B") => 2,
        _ => 0,
    };
    if radix != 0 {
        let digits = &text[2..];
        if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
            return f64::NAN;
        }
        return digits.chars().fold(0.0, |acc, c| {
            acc * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0))
        });
    }
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    if unsigned == "Infinity" {
        return if text.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    // Rust also reads "inf" and "nan" in any case; JS does not.
    if !unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.') {
        return f64::NAN;
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

/// JS truthiness of a field read off a point.
fn is_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// The JSON text of a field; a missing one reads as `null`.
fn json_text(value: Option<&Value>) -> String {
    value.map_or_else(|| "null".to_owned(), Value::to_string)
}

/// A stored step as JSON, so `5.0` is sent as `5`.
fn js_number_value(step: f64) -> Value {
    serde_json::from_str(&step.to_string()).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::{
        AttributedSeries, MAX_DELETE_CLAUSES_PER_BATCH, MAX_DELETE_QUERY_BYTES, StaleTip,
        js_string_number, stale_tip_delete_batches, unique_series_pairs, url_encoded_len,
    };

    #[test]
    fn string_steps_follow_js_number() {
        assert_eq!(js_string_number("0x10"), 16.0);
        assert_eq!(js_string_number("0O7"), 7.0);
        assert_eq!(js_string_number("0b101"), 5.0);
        assert_eq!(js_string_number("12.5"), 12.5);
        assert_eq!(js_string_number("+3"), 3.0);
        assert_eq!(js_string_number(".5"), 0.5);
        assert_eq!(js_string_number("1e3"), 1000.0);
        assert_eq!(js_string_number("-Infinity"), f64::NEG_INFINITY);
        for nan in ["0x", "0xg", "-0x10", "inf", "NaN", "infinity", "abc", "1_0"] {
            assert!(js_string_number(nan).is_nan(), "{nan} should be NaN");
        }
    }

    #[test]
    fn stale_tip_delete_batches_bounds_query_length_for_200_long_metrics() {
        let tips: Vec<StaleTip> = (0..200)
            .map(|i| StaleTip {
                experiment_id: "00000000-0000-0000-0000-000000000001".to_owned(),
                metric: format!("metric_{i:03}/{}", "x".repeat(240)),
                step: 10001.0 + f64::from(i),
            })
            .collect();
        let batches = stale_tip_delete_batches(&tips);
        assert!(
            batches.len() > 10,
            "expected multiple batches, got {}",
            batches.len()
        );
        let mut total_clauses = 0usize;
        for batch in &batches {
            let encoded = url_encoded_len(batch);
            assert!(
                encoded <= MAX_DELETE_QUERY_BYTES,
                "encoded length {encoded} exceeded {MAX_DELETE_QUERY_BYTES}"
            );
            let clauses = batch.matches("and(experiment_id.eq.").count();
            assert!((1..=MAX_DELETE_CLAUSES_PER_BATCH).contains(&clauses));
            total_clauses += clauses;
        }
        assert_eq!(total_clauses, 200);
    }

    #[test]
    fn unique_series_pairs_preserves_order_and_deduplicates() {
        let make = |e: &str, m: &str| AttributedSeries {
            experiment_id: e.to_owned(),
            metric: m.to_owned(),
            points: Vec::new(),
            steps: Vec::new(),
        };
        let series = vec![
            make("e1", "loss"),
            make("e2", "loss"),
            make("e1", "loss"),
            make("e1", "acc"),
        ];
        let (ids, metrics) = unique_series_pairs(&series);
        assert_eq!(ids, vec!["e1", "e2", "e1"]);
        assert_eq!(metrics, vec!["loss", "loss", "acc"]);
    }
}
