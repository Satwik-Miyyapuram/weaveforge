//! GitHub sign-in pieces for JavaScript (wf-core `github_connect`), used by
//! `apps/web/src/features/workspace/infrastructure/github-device.ts`.

use serde::Serialize;
use wasm_bindgen::prelude::{JsValue, wasm_bindgen};
use wf_core::github_connect::{
    DENIED, EXPIRED, PollStep, existing_repo_name, read_poll, repo_name,
};

/// One poll as the page reads it (`GithubPoll` in `github-device.ts`): a refusal carries its reason.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum WebPoll {
    Pending,
    SlowDown,
    Token { token: String },
    Failed { reason: String },
}

/// [`read_poll`] (TS `readGithubPoll`) on the token route's reply text.
///
/// # Errors
///
/// Fails only if the value cannot be converted to a JS value.
#[wasm_bindgen(js_name = readGithubPoll)]
pub fn read_github_poll(body: &str) -> Result<JsValue, serde_wasm_bindgen::Error> {
    let poll = match read_poll(body.as_bytes()) {
        PollStep::Pending => WebPoll::Pending,
        PollStep::SlowDown => WebPoll::SlowDown,
        PollStep::Token(token) => WebPoll::Token { token },
        PollStep::Denied => WebPoll::Failed {
            reason: DENIED.to_owned(),
        },
        PollStep::Expired => WebPoll::Failed {
            reason: EXPIRED.to_owned(),
        },
        PollStep::Failed(reason) => WebPoll::Failed { reason },
    };
    poll.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
}

/// [`repo_name`] (TS `githubRepoName`): the typed name, else `<login>-weaveforge`.
#[wasm_bindgen(js_name = githubRepoName)]
#[must_use]
pub fn github_repo_name(chosen: Option<String>, login: String) -> String {
    repo_name(chosen.as_deref(), &login)
}

/// [`existing_repo_name`] (TS `existingGithubRepoName`).
#[wasm_bindgen(js_name = existingGithubRepoName)]
#[must_use]
#[allow(clippy::needless_pass_by_value)] // wasm-bindgen needs owned arguments.
pub fn existing_github_repo_name(remote: Option<String>, login: String) -> Option<String> {
    existing_repo_name(remote.as_deref(), &login)
}
