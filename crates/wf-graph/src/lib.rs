//! Graph view helpers, ported from the TypeScript graph view: node and label sizing, the
//! timeline lanes, the topology key that says when the layout must rerun, the local graph
//! around a node, node colouring (year and link-count ramps, communities) and the graph
//! settings with their defaults.

pub mod graph_settings;
pub mod graph_sizing;
pub mod graph_timeline;
pub mod graph_topology;
pub mod local_graph;
pub mod node_colouring;
