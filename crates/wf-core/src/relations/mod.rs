//! Paper relations and the graph view, ported from `packages/core/src/features/relations/domain`.

pub mod citation_alert_log;
pub mod citation_alert_track;
pub mod citation_alerts;
pub mod citation_candidate;
pub mod citation_match;
pub mod graph_build;
pub mod graph_colour;
pub mod graph_tags;
pub mod paper_relation;
pub mod relation_phrase;
pub mod relation_rows;
pub mod semantic_scholar_citation;

// Graph layout and colouring live in wf-graph, re-exported at their old paths.
pub use wf_graph::{
    graph_settings, graph_sizing, graph_timeline, graph_topology, local_graph, node_colouring,
};
