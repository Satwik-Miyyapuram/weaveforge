/**
 * GitHub's device-flow poll reply (Rust `github_connect::read_poll`), re-exported from index.ts.
 */
import { readGithubPoll as rawReadGithubPoll } from "../pkg/wf_wasm.js";

/** One poll: still waiting, slow down, the token, or a refusal with a reason fit to show. */
export type GithubPoll =
  | { kind: "pending" }
  | { kind: "slowDown" }
  | { kind: "token"; token: string }
  | { kind: "failed"; reason: string };

/** Reads the token route's reply text. */
export function readGithubPoll(body: string): GithubPoll {
  return rawReadGithubPoll(body) as GithubPoll;
}
