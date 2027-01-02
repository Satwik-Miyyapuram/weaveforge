//! Citation-graph builder for JavaScript (wf-core `relations::graph_build`). The JS
//! name and signature match `apps/web/src/features/relations/application/build-graph-data.ts`;
//! list membership comes in as a `Map` of `Set`s and the lookups go out as `Map`s.

use std::collections::HashMap;

use js_sys::Array;
use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::{JsCast, JsValue};
use wf_core::relations::graph_build::{self, GraphBuildInput};

use super::{from_js_json_only, from_js_json_only_opt, to_js_json};

#[wasm_bindgen(inline_js = r#"
export function hydrateGraphBuildResult(raw) {
    const neighbors = new Map();
    const links = raw.data.links;
    for (let i = 0; i < links.length; i++) {
        const l = links[i];
        let a = neighbors.get(l.source);
        if (!a) { a = new Set(); neighbors.set(l.source, a); }
        a.add(l.target);
        let b = neighbors.get(l.target);
        if (!b) { b = new Set(); neighbors.set(l.target, b); }
        b.add(l.source);
    }
    return {
        data: raw.data,
        neighbors,
        tagToPapers: new Map(Object.entries(raw.tagToPapers)),
        tagToNotes: new Map(Object.entries(raw.tagToNotes)),
    };
}
"#)]
extern "C" {
    #[wasm_bindgen(js_name = hydrateGraphBuildResult)]
    fn hydrate_graph_build_result(raw: JsValue) -> JsValue;
}

/// List id to member ids, from a `Map` of `Set`s; `undefined` is empty.
fn membership_of(
    membership: Option<JsValue>,
) -> Result<HashMap<String, Vec<String>>, serde_wasm_bindgen::Error> {
    let Some(membership) = membership else {
        return Ok(HashMap::new());
    };
    Array::from(&membership)
        .iter()
        .map(|entry| {
            let entry: Array = entry.unchecked_into();
            let id: String = serde_wasm_bindgen::from_value(entry.get(0))?;
            let ids: Vec<String> =
                serde_wasm_bindgen::from_value(Array::from(&entry.get(1)).into())?;
            Ok((id, ids))
        })
        .collect()
}

/// [`build_graph_data`](graph_build::build_graph_data): nodes, links and lookups for one graph view.
/// `membership` is list id to member ids; it and the trailing arrays default to empty.
///
/// # Errors
///
/// Fails if an argument has the wrong shape, or the result cannot be serialised.
#[wasm_bindgen(
    js_name = buildGraphData,
    unchecked_return_type = "{ data: { nodes: (B.GraphNode & { x?: number; y?: number; fx?: number; fy?: number })[]; links: B.GraphLink[] }; neighbors: Map<string, Set<string>>; tagToPapers: Map<string, string[]>; tagToNotes: Map<string, string[]> }"
)]
#[allow(clippy::too_many_arguments)] // The caller's positional signature.
pub fn build_graph_data_js(
    #[wasm_bindgen(unchecked_param_type = "B.GraphBuildPaper[]")] papers: JsValue,
    #[wasm_bindgen(unchecked_param_type = "B.PaperRelation[]")] relations: JsValue,
    #[wasm_bindgen(unchecked_param_type = "B.GraphViewSettings")] settings: JsValue,
    #[wasm_bindgen(unchecked_optional_param_type = "ReadonlyMap<string, ReadonlySet<string>>")]
    membership: Option<JsValue>,
    #[wasm_bindgen(unchecked_optional_param_type = "B.GraphBuildList[]")] lists: Option<JsValue>,
    #[wasm_bindgen(unchecked_optional_param_type = "B.GraphBuildNote[]")] notes: Option<JsValue>,
    #[wasm_bindgen(unchecked_optional_param_type = "B.GraphBuildSection[]")] sections: Option<
        JsValue,
    >,
    #[wasm_bindgen(unchecked_optional_param_type = "B.GraphBuildExperiment[]")] experiments: Option<
        JsValue,
    >,
) -> Result<JsValue, JsValue> {
    let input = GraphBuildInput {
        papers: from_js_json_only(papers)?,
        relations: from_js_json_only(relations)?,
        settings: from_js_json_only(settings)?,
        membership: membership_of(membership)?,
        lists: from_js_json_only_opt(lists)?,
        notes: from_js_json_only_opt(notes)?,
        sections: from_js_json_only_opt(sections)?,
        experiments: from_js_json_only_opt(experiments)?,
    };
    let raw = to_js_json(&graph_build::build_graph_data_parts(&input))?;
    Ok(hydrate_graph_build_result(raw))
}
