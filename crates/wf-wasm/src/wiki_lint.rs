//! Wiki lint for JavaScript (wf-core `ai::wiki_lint`). The JS names match
//! `packages/core/src/features/ai-assistant/domain/parts.ts`.

use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::ai::wiki_lint::{self, LintReport, WikiPageRef};

use super::{from_js_json_only, from_js_json_only_opt, to_js_json};

/// [`lint_wiki`](wiki_lint::lint_wiki). A missing `otherTitles` means none, as in the TS default.
///
/// # Errors
///
/// Fails if `pages` is not a list of `{ id, title, body, aliases? }` objects, or `otherTitles`
/// is not a list of strings.
#[wasm_bindgen(js_name = lintWiki, unchecked_return_type = "B.LintReport")]
pub fn lint_wiki_js(
    #[wasm_bindgen(unchecked_param_type = "readonly unknown[]")] pages: JsValue,
    #[wasm_bindgen(unchecked_optional_param_type = "readonly string[]")] other_titles: Option<
        JsValue,
    >,
) -> Result<JsValue, JsValue> {
    let pages: Vec<WikiPageRef> = from_js_json_only(pages)?;
    let other_titles: Vec<String> = from_js_json_only_opt(other_titles)?;
    to_js_json(&wiki_lint::lint_wiki(&pages, &other_titles))
}

/// [`plan_fix_order`](wiki_lint::plan_fix_order).
///
/// # Errors
///
/// Fails if `report` is not a `LintReport` object.
#[wasm_bindgen(js_name = planFixOrder, unchecked_return_type = "B.FixStep[]")]
pub fn plan_fix_order_js(
    #[wasm_bindgen(unchecked_param_type = "B.LintReport")] report: JsValue,
) -> Result<JsValue, JsValue> {
    let report: LintReport = from_js_json_only(report)?;
    to_js_json(&wiki_lint::plan_fix_order(&report))
}
