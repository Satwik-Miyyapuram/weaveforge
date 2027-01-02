//! The MCP JSON-RPC router behind POST `/mcp`. Ported from `routeMcpRequest` in
//! apps/shell/sidecar/src/local-mcp.ts, plus `trackingFor` / `projectsFrom` in local-api.ts.
//!
//! Tool calls are sync and run under the vault lock. `search_workspace` is split so the
//! page's ranker is awaited with the lock released.

use std::sync::Arc;

use serde_json::{Map, Value, json};

use super::mcp_call::{Ctx, call_tool, search_answer, search_hits};
use super::mcp_draft::canonical_ai_tool_name;
use super::mcp_projects::resolve_projects;
use super::mcp_read::PROTOCOL_VERSION;
use super::mcp_tools::{TrackingSetup, tools, tracking_setup, tracking_tool};
use super::{BoxFuture, McpHome, McpRouter, SemanticRanker};
use crate::vault::VaultState;

/// The tracking tool's name, as `tracking_tool()` lists it.
const TRACKING_TOOL_NAME: &str = "experiment_tracking_setup";

/// The app's MCP server: reads the chosen folder, asks the page to rank, and names projects.
pub struct LocalMcp {
    vault: VaultState,
    ranker: Option<Arc<dyn SemanticRanker>>,
    home: Option<McpHome>,
}

impl LocalMcp {
    /// `ranker` orders search hits; `home` is where Connect left the token.
    #[must_use]
    pub fn new(
        vault: VaultState,
        ranker: Option<Arc<dyn SemanticRanker>>,
        home: Option<McpHome>,
    ) -> Self {
        Self {
            vault,
            ranker,
            home,
        }
    }

    /// The app's project names: the open folder's top-level folders, none when no folder is open.
    async fn project_names(&self) -> Vec<String> {
        let vault = self.vault.clone();
        tokio::task::spawn_blocking(move || {
            let session = vault.read();
            if session.root().is_none() {
                return Vec::new();
            }
            resolve_projects(&session)
                .into_iter()
                .map(|project| project.name)
                .collect()
        })
        .await
        .unwrap_or_default()
    }

    /// Tracking help when the token may log runs and Connect has run (TS `trackingFor`).
    async fn tracking(&self, allowed: bool) -> Option<TrackingSetup> {
        let home = self.home.as_ref()?;
        if !allowed {
            return None;
        }
        let projects = self.project_names().await;
        Some(TrackingSetup {
            api_url: home.api_url.clone(),
            token_file: home.token_file.clone(),
            projects,
        })
    }

    /// Whether tracking would be offered. It needs the permission and the Connect home,
    /// never a database query, so a files-only desktop folder still gets it.
    fn can_track(&self, allowed: bool) -> bool {
        allowed && self.home.is_some()
    }

    /// One tool call. `Err` is the message shown to the agent.
    async fn call(&self, name: &str, args: &Map<String, Value>) -> Result<Value, String> {
        let canonical = canonical_ai_tool_name(name);
        if canonical != "search_workspace" {
            let vault = self.vault.clone();
            let name = name.to_owned();
            let args = args.clone();
            let is_write = canonical.starts_with("suggest_");
            return tokio::task::spawn_blocking(move || {
                if is_write {
                    let session = vault.lock();
                    let projects = resolve_projects(&session);
                    call_tool(&session, &name, &args, &projects)
                } else {
                    let session = vault.read();
                    let projects = resolve_projects(&session);
                    call_tool(&session, &name, &args, &projects)
                }
            })
            .await
            .map_err(|_| "The tool call did not finish.".to_owned())?;
        }
        let vault = self.vault.clone();
        let args = args.clone();
        let (query, hits) = tokio::task::spawn_blocking(move || {
            let session = vault.read();
            let projects = resolve_projects(&session);
            search_hits(&Ctx {
                session: &session,
                params: &args,
                projects: &projects,
            })
        })
        .await
        .map_err(|_| "The search did not finish.".to_owned())??;
        let ordered = match &self.ranker {
            Some(ranker) if !hits.is_empty() => {
                ranker
                    .rank(
                        &query,
                        hits.iter().map(|hit| hit.filename.clone()).collect(),
                    )
                    .await
            }
            _ => None,
        };
        search_answer(hits, ordered.as_deref())
    }

    /// Answers one JSON-RPC message (TS `routeMcpRequest`).
    async fn answer(&self, message: Value, may_suggest: bool, tracking: bool) -> Option<Value> {
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let method = message
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let empty = Map::new();
        let params = message
            .get("params")
            .and_then(Value::as_object)
            .unwrap_or(&empty);
        match method {
            "initialize" => Some(ok(
                &id,
                &json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "weaveforge-workspace", "version": "1" },
                }),
            )),
            "notifications/initialized" => None,
            "ping" => Some(ok(&id, &json!({}))),
            "tools/list" => {
                let mut listed = tools();
                if !may_suggest {
                    listed.retain(|tool| {
                        !tool["name"]
                            .as_str()
                            .unwrap_or_default()
                            .starts_with("suggest_")
                    });
                }
                if self.can_track(tracking) {
                    listed.push(tracking_tool());
                }
                Some(ok(&id, &json!({ "tools": listed })))
            }
            "tools/call" => Some(self.tools_call(&id, params, may_suggest, tracking).await),
            _ if id.is_null() => None,
            _ => Some(err(&id, -32601, &format!("No method named {method}."))),
        }
    }

    /// Answers `tools/call`; refusals and failures are tool errors, not protocol ones.
    async fn tools_call(
        &self,
        id: &Value,
        params: &Map<String, Value>,
        may_suggest: bool,
        tracking: bool,
    ) -> Value {
        let empty = Map::new();
        let name = params
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let args = params
            .get("arguments")
            .and_then(Value::as_object)
            .unwrap_or(&empty);
        if !may_suggest && canonical_ai_tool_name(name).starts_with("suggest_") {
            return tool_error(id, "This token may read only; it cannot leave drafts.");
        }
        if name == TRACKING_TOOL_NAME {
            return match self.tracking(tracking).await {
                Some(setup) => ok(
                    id,
                    &json!({ "content": [{ "type": "text", "text": tracking_setup(&setup) }] }),
                ),
                None => tool_error(
                    id,
                    "This token cannot log experiments. Press Connect in WeaveForge again.",
                ),
            };
        }
        match self.call(name, args).await {
            Ok(result) => ok(id, &result),
            // The call was well-formed and the answer is "no".
            Err(message) if message.is_empty() => tool_error(id, "That did not work."),
            Err(message) => tool_error(id, &message),
        }
    }
}

impl McpRouter for LocalMcp {
    fn route<'a>(
        &'a self,
        message: Value,
        may_suggest: bool,
        tracking: bool,
    ) -> BoxFuture<'a, Option<Value>> {
        Box::pin(self.answer(message, may_suggest, tracking))
    }
}

/// What tools/list answers for a token that may suggest; the bridge caches it (TS `listedTools`).
#[must_use]
pub fn listed_tools(with_tracking: bool) -> Vec<Value> {
    let mut listed = tools();
    if with_tracking {
        listed.push(tracking_tool());
    }
    listed
}

fn ok(id: &Value, result: &Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn tool_error(id: &Value, message: &str) -> Value {
    ok(
        id,
        &json!({ "isError": true, "content": [{ "type": "text", "text": message }] }),
    )
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::future::Future;
    use std::path::PathBuf;
    use std::sync::Mutex;

    use super::*;

    /// A workspace with one note, adopted as the chosen folder. Removed on drop.
    struct Fixture {
        root: PathBuf,
        vault: VaultState,
    }

    impl Fixture {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir()
                .join(format!("wf-shell-local-mcp-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join(".weaveforge")).expect("create workspace");
            fs::create_dir_all(root.join("notes")).expect("create notes");
            fs::write(
                root.join("notes").join("a.note.md"),
                "# Kettle\nboiling water\n",
            )
            .expect("write a");
            fs::write(root.join("notes").join("b.note.md"), "more water here\n").expect("write b");
            let vault = VaultState::new();
            assert!(
                vault
                    .lock()
                    .adopt(Some(root.as_path()))
                    .expect("adopt workspace")
                    .is_some()
            );
            Self { root, vault }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    /// Reverses the candidates and records what it was asked.
    #[derive(Default)]
    struct Reverse {
        asked: Mutex<Vec<String>>,
    }

    impl SemanticRanker for Reverse {
        fn rank<'a>(
            &'a self,
            query: &'a str,
            mut candidates: Vec<String>,
        ) -> BoxFuture<'a, Option<Vec<String>>> {
            self.asked.lock().expect("asked").push(query.to_owned());
            candidates.reverse();
            Box::pin(async move { Some(candidates) })
        }
    }

    fn block_on<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
            .block_on(future)
    }

    fn home() -> McpHome {
        McpHome {
            api_url: "http://127.0.0.1:27123".to_owned(),
            token_file: "/home/u/.weaveforge/mcp.json".to_owned(),
        }
    }

    fn route(mcp: &LocalMcp, message: Value, may_suggest: bool, tracking: bool) -> Option<Value> {
        block_on(mcp.route(message, may_suggest, tracking))
    }

    fn names(answer: &Value) -> Vec<String> {
        answer["result"]["tools"]
            .as_array()
            .expect("tools")
            .iter()
            .map(|t| t["name"].as_str().unwrap_or_default().to_owned())
            .collect()
    }

    #[allow(clippy::needless_pass_by_value, reason = "test helper takes literals")]
    fn call(mcp: &LocalMcp, name: &str, args: Value, may_suggest: bool, tracking: bool) -> Value {
        let message = json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": name, "arguments": args } });
        route(mcp, message, may_suggest, tracking).expect("answer")["result"].clone()
    }

    #[test]
    fn initialize_ping_and_notifications() {
        let fx = Fixture::new("init");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let init = route(
            &mcp,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize" }),
            true,
            false,
        )
        .expect("init");
        assert_eq!(init["id"], json!(1));
        assert_eq!(init["result"]["protocolVersion"], json!(PROTOCOL_VERSION));
        assert_eq!(
            init["result"]["serverInfo"]["name"],
            json!("weaveforge-workspace")
        );
        assert_eq!(
            route(&mcp, json!({ "id": "x", "method": "ping" }), true, false).expect("ping")["result"],
            json!({})
        );
        assert!(
            route(
                &mcp,
                json!({ "method": "notifications/initialized" }),
                true,
                false
            )
            .is_none()
        );
    }

    #[test]
    fn unknown_method_errors_only_for_requests() {
        let fx = Fixture::new("unknown");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let answer =
            route(&mcp, json!({ "id": 2, "method": "nope" }), true, false).expect("answer");
        assert_eq!(
            answer["error"],
            json!({ "code": -32601, "message": "No method named nope." })
        );
        assert!(route(&mcp, json!({ "method": "nope" }), true, false).is_none());
    }

    #[test]
    fn tools_list_hides_suggest_for_read_only_tokens() {
        let fx = Fixture::new("list");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let all = names(
            &route(
                &mcp,
                json!({ "id": 1, "method": "tools/list" }),
                true,
                false,
            )
            .expect("all"),
        );
        let read = names(
            &route(
                &mcp,
                json!({ "id": 1, "method": "tools/list" }),
                false,
                false,
            )
            .expect("read"),
        );
        assert!(all.iter().any(|n| n.starts_with("suggest_")));
        assert!(!read.iter().any(|n| n.starts_with("suggest_")));
        assert!(read.contains(&"search_workspace".to_owned()));
        assert!(!all.contains(&TRACKING_TOOL_NAME.to_owned()));
    }

    /// Makes a project folder in the open folder.
    fn with_project(fx: &Fixture, name: &str) {
        fs::create_dir_all(fx.root.join(name).join("notes")).expect("project folder");
    }

    #[test]
    fn an_open_folder_lists_its_folders_as_projects() {
        let fx = Fixture::new("files-projects");
        with_project(&fx, "Lab");
        let ignored = json!({ "id": "proj-1", "name": "Stale" }).to_string();
        fs::write(fx.root.join(".weaveforge").join("workspace.json"), ignored).expect("workspace");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let answer = call(&mcp, "list_projects", json!({}), false, false);
        assert!(answer.to_string().contains("Lab"), "{answer}");
        assert!(!answer.to_string().contains("Stale"), "{answer}");
    }

    #[test]
    fn a_leftover_0_9_7_report_still_offers_tracking() {
        let fx = Fixture::new("tracking-files");
        let dir = fx.root.join(".weaveforge").join("migration-0.9.7");
        fs::create_dir_all(&dir).expect("migration dir");
        let report = json!({ "version": 1, "state": "incomplete" }).to_string();
        fs::write(dir.join("report.json"), report).expect("write report");
        let files = LocalMcp::new(fx.vault.clone(), None, Some(home()));
        let list = json!({ "id": 1, "method": "tools/list" });
        assert!(
            names(&route(&files, list, true, true).expect("list"))
                .contains(&TRACKING_TOOL_NAME.to_owned())
        );
        let setup = call(&files, TRACKING_TOOL_NAME, json!({}), true, true);
        assert!(setup.get("isError").is_none());
    }

    #[test]
    fn tracking_tool_needs_permission_and_home() {
        let fx = Fixture::new("tracking");
        with_project(&fx, "Tea");
        let bare = LocalMcp::new(fx.vault.clone(), None, None);
        let full = LocalMcp::new(fx.vault.clone(), None, Some(home()));
        let list = json!({ "id": 1, "method": "tools/list" });
        assert!(
            !names(&route(&bare, list.clone(), true, true).expect("bare"))
                .contains(&TRACKING_TOOL_NAME.to_owned())
        );
        assert!(
            !names(&route(&full, list.clone(), true, false).expect("no perm"))
                .contains(&TRACKING_TOOL_NAME.to_owned())
        );
        assert!(
            names(&route(&full, list, true, true).expect("full"))
                .contains(&TRACKING_TOOL_NAME.to_owned())
        );

        let refused = call(&bare, TRACKING_TOOL_NAME, json!({}), true, true);
        assert_eq!(refused["isError"], json!(true));
        assert_eq!(
            refused["content"][0]["text"],
            json!("This token cannot log experiments. Press Connect in WeaveForge again.")
        );
        let setup = call(&full, TRACKING_TOOL_NAME, json!({}), true, true);
        assert!(setup.get("isError").is_none());
        assert!(
            setup["content"][0]["text"]
                .as_str()
                .unwrap_or_default()
                .contains("Tea")
        );
    }

    #[test]
    fn read_only_tokens_cannot_suggest() {
        let fx = Fixture::new("readonly");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let answer = call(
            &mcp,
            "suggest_note_create",
            json!({ "title": "x" }),
            false,
            false,
        );
        assert_eq!(answer["isError"], json!(true));
        assert_eq!(
            answer["content"][0]["text"],
            json!("This token may read only; it cannot leave drafts.")
        );
    }

    #[test]
    fn unknown_tool_is_a_tool_error() {
        let fx = Fixture::new("unknowntool");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let answer = call(&mcp, "no_such_tool", json!({}), true, false);
        assert_eq!(answer["isError"], json!(true));
        assert_eq!(
            answer["content"][0]["text"],
            json!("No tool named no_such_tool.")
        );
    }

    #[test]
    fn search_asks_the_ranker_without_holding_the_lock() {
        let fx = Fixture::new("search");
        let ranker = Arc::new(Reverse::default());
        let mcp = LocalMcp::new(fx.vault.clone(), Some(ranker.clone()), None);
        let answer = call(
            &mcp,
            "search_workspace",
            json!({ "query": "water" }),
            true,
            false,
        );
        assert!(answer.get("isError").is_none(), "{answer}");
        assert_eq!(
            *ranker.asked.lock().expect("asked"),
            vec!["water".to_owned()]
        );
        let text = answer["content"][0]["text"].as_str().unwrap_or_default();
        let (a, b) = (
            text.find("a.note.md").expect("a listed"),
            text.find("b.note.md").expect("b listed"),
        );
        assert!(b < a, "ranker order kept: {text}");
    }

    #[test]
    fn export_bibtex_renders_matching_papers() {
        let fx = Fixture::new("bibtex");
        with_project(&fx, "Thesis");
        fs::create_dir_all(fx.root.join("Thesis").join("papers")).expect("papers dir");
        fs::write(
            fx.root.join("Thesis").join("papers").join("vae.paper.md"),
            "---\nweaveforge-id: \"p1\"\nweaveforge-type: \"paper\"\ntitle: \"Auto-Encoding Variational Bayes\"\nauthors: [\"Diederik P. Kingma\", \"Max Welling\"]\nyear: 2014\nvenue: \"ICLR\"\nstatus: \"read\"\n---\n",
        )
        .expect("write p1");
        fs::write(
            fx.root.join("Thesis").join("papers").join("gan.paper.md"),
            "---\nweaveforge-id: \"p2\"\nweaveforge-type: \"paper\"\ntitle: \"Generative Adversarial Nets\"\nauthors: [\"Ian Goodfellow\"]\nyear: 2014\nvenue: \"NeurIPS\"\nstatus: \"to_read\"\n---\n",
        )
        .expect("write p2");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);

        let all = call(&mcp, "export_bibtex", json!({}), false, false);
        assert!(all.get("isError").is_none(), "{all}");
        let all_text = all["content"][0]["text"].as_str().unwrap_or_default();
        assert!(all_text.contains("@inproceedings{"), "{all_text}");
        assert!(
            all_text.contains("Auto-Encoding Variational Bayes"),
            "{all_text}"
        );
        assert!(
            all_text.contains("Generative Adversarial Nets"),
            "{all_text}"
        );

        let only_read = call(
            &mcp,
            "export_bibtex",
            json!({ "status": "read" }),
            false,
            false,
        );
        let read_text = only_read["content"][0]["text"].as_str().unwrap_or_default();
        assert!(
            read_text.contains("Auto-Encoding Variational Bayes"),
            "{read_text}"
        );
        assert!(
            !read_text.contains("Generative Adversarial Nets"),
            "{read_text}"
        );
    }

    #[test]
    fn get_ink_notes_returns_png_image_block() {
        use base64::Engine as _;
        use base64::engine::general_purpose::STANDARD as BASE64;
        use wf_ink::chunk::{encode_ink_chunk_body, ink_chunk_header_bytes};
        use wf_ink::ink_page::{
            InkColour, InkStrokeInput, InkTool, blank_ink_page, make_ink_stroke,
        };
        use wf_ink::paper::InkPaper;

        let fx = Fixture::new("inknotes");
        with_project(&fx, "Thesis");
        fs::write(
            fx.root.join("Thesis").join("notes").join("sketch.note.md"),
            "---\nweaveforge-id: \"n-ink\"\nweaveforge-type: \"vault_page\"\ntitle: \"Sketch\"\n---\n",
        )
        .expect("write sketch note");
        let ink_dir = fx.root.join("Thesis").join("notes").join("sketch.note.ink");
        fs::create_dir_all(&ink_dir).expect("ink dir");
        let mut page = blank_ink_page(InkPaper::Blank);
        page.strokes.push(make_ink_stroke(InkStrokeInput {
            points: vec![100.0, 100.0, 500.0, 250.0, 900.0, 120.0],
            pressures: Some(vec![128.0, 128.0, 128.0]),
            width: Some(14.0),
            tool: Some(InkTool::Pen),
            colour: Some(InkColour::Accent),
            t0: Some(0.0),
            shape: None,
            line_index: None,
        }));
        let body = encode_ink_chunk_body(&page).expect("encode body");
        let body_len = u32::try_from(body.len()).expect("body len fits u32");
        let mut chunk = ink_chunk_header_bytes(body_len, body_len, false);
        chunk.extend_from_slice(&body);
        fs::write(ink_dir.join("page-1.inkb"), &chunk).expect("write inkb");

        let mcp = LocalMcp::new(fx.vault.clone(), None, None);
        let ans = call(
            &mcp,
            "get_ink_notes",
            json!({ "ref": "Sketch" }),
            false,
            false,
        );
        assert!(ans.get("isError").is_none(), "{ans}");
        let blocks = ans["content"].as_array().expect("content array");
        assert_eq!(blocks.len(), 2, "expected text + image blocks: {ans}");
        assert_eq!(blocks[0]["type"], json!("text"));
        assert_eq!(blocks[1]["type"], json!("image"));
        assert_eq!(blocks[1]["mimeType"], json!("image/png"));
        let decoded = BASE64
            .decode(blocks[1]["data"].as_str().expect("b64"))
            .expect("valid base64");
        assert_eq!(&decoded[0..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn suggest_paper_add_leaves_valid_draft_and_respects_readonly() {
        let fx = Fixture::new("paperadd");
        let mcp = LocalMcp::new(fx.vault.clone(), None, None);

        let refused = call(
            &mcp,
            "suggest_paper_add",
            json!({ "title": "Attention Is All You Need" }),
            false,
            false,
        );
        assert_eq!(refused["isError"], json!(true));

        let ok = call(
            &mcp,
            "suggest_paper_add",
            json!({
                "title": "Attention Is All You Need",
                "authors": ["Ashish Vaswani", "Noam Shazeer"],
                "year": 2017,
                "doi": "10.48550/arXiv.1706.03762",
                "rationale": "Core transformer reference."
            }),
            true,
            false,
        );
        assert!(ok.get("isError").is_none(), "{ok}");
        let proposals_dir = fx.root.join(".weaveforge").join("proposals");
        let files: Vec<_> = fs::read_dir(&proposals_dir)
            .expect("proposals dir")
            .filter_map(Result::ok)
            .collect();
        assert_eq!(files.len(), 1);
        let raw = fs::read_to_string(files[0].path()).expect("read draft");
        let parsed: Value = serde_json::from_str(&raw).expect("valid json");
        assert_eq!(parsed["kind"], json!("zotero_import"));
        assert_eq!(parsed["tool"], json!("suggest_paper_add"));
        assert_eq!(
            parsed["payload"]["title"],
            json!("Attention Is All You Need")
        );
        assert_eq!(parsed["payload"]["year"], json!(2017));
    }
}
