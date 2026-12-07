//! GitHub sign-in pieces shared by the desktop shell (`apps/shell/src/github_connect.rs`) and the
//! web app (`apps/web/src/features/workspace/infrastructure/github-device.ts`): reading one
//! device-flow poll, the repo name for a workspace, and spotting a refused token.

use serde_json::Value;
use url::Url;

/// GitHub's longest repo name.
const MAX_REPO_NAME: usize = 100;

/// Shown when the reader declines on github.com.
pub const DENIED: &str = "GitHub sign-in was declined.";
/// Shown when the code ran out before the reader approved.
pub const EXPIRED: &str = "The GitHub code expired. Start again.";
/// Shown when the page cancelled the wait.
pub const CANCELLED: &str = "GitHub sign-in was cancelled.";
/// Shown when GitHub cannot be reached or answers nonsense.
pub const UNREACHABLE: &str = "Could not reach GitHub. Check the connection and try again.";

/// One poll's outcome.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PollStep {
    /// Not approved yet.
    Pending,
    /// Polling too fast: wait longer.
    SlowDown,
    /// Approved: the access token.
    Token(String),
    /// The reader declined.
    Denied,
    /// The code ran out.
    Expired,
    /// Anything else, with GitHub's reason.
    Failed(String),
}

/// Reads one `login/oauth/access_token` reply.
#[must_use]
pub fn read_poll(body: &[u8]) -> PollStep {
    let Ok(reply) = serde_json::from_slice::<Value>(body) else {
        return PollStep::Failed(UNREACHABLE.to_owned());
    };
    if let Some(token) = reply.get("access_token").and_then(Value::as_str) {
        return if token.is_empty() {
            PollStep::Failed(UNREACHABLE.to_owned())
        } else {
            PollStep::Token(token.to_owned())
        };
    }
    match reply.get("error").and_then(Value::as_str) {
        Some("authorization_pending") => PollStep::Pending,
        Some("slow_down") => PollStep::SlowDown,
        Some("access_denied") => PollStep::Denied,
        Some("expired_token") => PollStep::Expired,
        other => {
            let why = reply
                .get("error_description")
                .and_then(Value::as_str)
                .or(other)
                .unwrap_or("no reason given");
            PollStep::Failed(format!("GitHub refused the sign-in: {why}"))
        }
    }
}

/// The repo to sync to: the name the user typed, else `<login>-weaveforge`, made safe for GitHub
/// (lowercase ASCII letters, digits, `-`, `_`, `.`; at most 100 characters).
#[must_use]
pub fn repo_name(chosen: Option<&str>, login: &str) -> String {
    let clean = |s: &str| {
        let mut out = String::new();
        for c in s.trim().chars().flat_map(char::to_lowercase) {
            let c = if c.is_ascii_alphanumeric() || "_.".contains(c) {
                c
            } else {
                '-'
            };
            if !(c == '-' && out.ends_with('-')) {
                out.push(c);
            }
        }
        out.trim_matches(|c| c == '-' || c == '.').to_owned()
    };
    let mut name = match chosen.map(clean).filter(|s| !s.is_empty()) {
        Some(typed) => typed,
        None => match clean(login) {
            l if l.is_empty() => "weaveforge-workspace".to_owned(),
            l => format!("{l}-weaveforge"),
        },
    };
    name.truncate(MAX_REPO_NAME);
    name.trim_end_matches(['-', '.']).to_owned()
}

/// Whether a git or GitHub failure means the token was refused or missing.
#[must_use]
pub fn is_auth_failure(reason: &str) -> bool {
    let reason = reason.to_ascii_lowercase();
    [
        "token was refused",
        "add a token",
        "401",
        "unauthorized",
        "authentication",
        "bad credentials",
    ]
    .iter()
    .any(|sign| reason.contains(sign))
}

fn is_github(url: &Url) -> bool {
    url.host_str()
        .is_some_and(|host| host.eq_ignore_ascii_case("github.com"))
}

/// Whether `reason`, from a sync with the remote `url`, means GitHub wants a new sign-in.
#[must_use]
pub fn needs_github_reauth(url: Option<&str>, reason: &str) -> bool {
    url.and_then(|u| Url::parse(u).ok())
        .is_some_and(|u| is_github(&u))
        && is_auth_failure(reason)
}

/// The repo name in `remote` when it is `https://github.com/<login>/<name>`, so a reconnect
/// keeps syncing to the same repo.
#[must_use]
pub fn existing_repo_name(remote: Option<&str>, login: &str) -> Option<String> {
    let url = Url::parse(remote?).ok().filter(is_github)?;
    let mut parts = url.path_segments()?;
    let (owner, name, rest) = (parts.next()?, parts.next()?, parts.next());
    let name = name.strip_suffix(".git").unwrap_or(name);
    (owner.eq_ignore_ascii_case(login) && !name.is_empty() && rest.is_none())
        .then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_poll_reply_reads_as_its_step() {
        assert_eq!(
            read_poll(br#"{"error":"authorization_pending"}"#),
            PollStep::Pending
        );
        assert_eq!(
            read_poll(br#"{"access_token":"gho_x"}"#),
            PollStep::Token("gho_x".to_owned())
        );
        assert_eq!(
            read_poll(b"<html>"),
            PollStep::Failed(UNREACHABLE.to_owned())
        );
    }

    #[test]
    fn a_reconnect_keeps_the_repo_only_for_the_same_account() {
        let url = Some("https://github.com/Octo/weaveforge-thesis.git");
        assert_eq!(
            existing_repo_name(url, "octo").as_deref(),
            Some("weaveforge-thesis")
        );
        assert_eq!(existing_repo_name(url, "mallory"), None);
        assert_eq!(repo_name(Some("My Thesis"), "octo"), "my-thesis");
        assert_eq!(repo_name(None, "Octo-Cat"), "octo-cat-weaveforge");
        assert_eq!(repo_name(Some("  "), "octo"), "octo-weaveforge");
    }
}
