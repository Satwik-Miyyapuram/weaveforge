//! Library tidy-up for JavaScript (wf-core `papers::library_tidy`). The TS wrappers in
//! `packages/wf-wasm/src/papers-library-tidy.ts` re-export the generated types.

use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::{JsError, JsValue};
use wf_core::papers::library_tidy::{
    TidyPaper, find_duplicate_groups, is_conference_copy, pick_keeper, title_fixes,
};

use super::{from_js_json_only, to_js_json};

fn js_val_error(value: JsValue) -> JsError {
    JsError::new(
        &value
            .as_string()
            .unwrap_or_else(|| "invalid input".to_owned()),
    )
}

/// [`title_fixes`] (TS `titleFixes`). Only papers whose title needs a fix are listed.
///
/// # Errors
///
/// Fails if `papers` is not a list of paper summaries, or the result cannot be converted.
#[wasm_bindgen(js_name = titleFixes, unchecked_return_type = "B.TitleFix[]")]
pub fn title_fixes_js(
    #[wasm_bindgen(unchecked_param_type = "readonly B.TidyPaper[]")] papers: JsValue,
) -> Result<JsValue, JsError> {
    let papers: Vec<TidyPaper> = from_js_json_only(papers).map_err(js_val_error)?;
    to_js_json(&title_fixes(&papers)).map_err(js_val_error)
}

/// [`find_duplicate_groups`] (TS `findDuplicateGroups`). Groups of two or more papers.
///
/// # Errors
///
/// Fails if `papers` is not a list of paper summaries, or the result cannot be converted.
#[wasm_bindgen(js_name = findDuplicateGroups, unchecked_return_type = "B.DuplicateGroup[]")]
pub fn find_duplicate_groups_js(
    #[wasm_bindgen(unchecked_param_type = "readonly B.TidyPaper[]")] papers: JsValue,
) -> Result<JsValue, JsError> {
    let papers: Vec<TidyPaper> = from_js_json_only(papers).map_err(js_val_error)?;
    to_js_json(&find_duplicate_groups(&papers)).map_err(js_val_error)
}

/// [`pick_keeper`] (TS `pickKeeper`), returning the kept paper's id.
///
/// # Errors
///
/// Fails if `group` is not a list of paper summaries, or it is empty.
#[wasm_bindgen(js_name = pickKeeper)]
pub fn pick_keeper_js(
    #[wasm_bindgen(unchecked_param_type = "readonly B.TidyPaper[]")] group: JsValue,
) -> Result<String, JsError> {
    let group: Vec<TidyPaper> = from_js_json_only(group).map_err(js_val_error)?;
    let refs: Vec<&TidyPaper> = group.iter().collect();
    pick_keeper(&refs)
        .map(|paper| paper.id.clone())
        .ok_or_else(|| JsError::new("pickKeeper needs at least one paper"))
}

/// [`is_conference_copy`] (TS `isConferenceCopy`).
///
/// # Errors
///
/// Fails if `paper` is not a paper summary.
#[wasm_bindgen(js_name = isConferenceCopy)]
pub fn is_conference_copy_js(
    #[wasm_bindgen(unchecked_param_type = "B.TidyPaper")] paper: JsValue,
) -> Result<bool, JsError> {
    let paper: TidyPaper = from_js_json_only(paper).map_err(js_val_error)?;
    Ok(is_conference_copy(&paper))
}
